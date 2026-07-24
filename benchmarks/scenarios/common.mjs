import path from "node:path";

export function buildAttachmentQuery(prompt, caseId, uploadedDocuments) {
  const storageUris = uploadedDocuments.map((doc) => `storage://${caseId}/${doc.id}`);
  return `${prompt}\n\n[附加文档]:\n${storageUris.join("\n")}`;
}

export function getLastAssistantMessage(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      return messages[i];
    }
  }
  return null;
}

function buildCanvasAudit(files) {
  const parseJson = (name, fallback) => {
    try {
      return JSON.parse(files?.[name] || JSON.stringify(fallback));
    } catch {
      return fallback;
    }
  };
  const segments = parseJson("segments.json", []);
  const drafts = parseJson("draft_segments.json", {});
  const reconciliation = parseJson("translation_reconciliation.json", null);
  const sourceIds = Array.isArray(segments) ? segments.map(segment => String(segment?.id || "")).filter(Boolean) : [];
  const outputIds = Object.entries(drafts && typeof drafts === "object" ? drafts : {})
    .filter(([, value]) => typeof value?.target === "string" && value.target.trim().length > 0)
    .map(([id]) => id);
  const sourceSet = new Set(sourceIds);
  const outputSet = new Set(outputIds);
  const sourceBoldSegmentIds = Array.isArray(segments)
    ? segments.filter(segment => String(segment?.source || "").includes("**")).map(segment => String(segment.id))
    : [];
  const outputBoldSegmentIds = Object.entries(drafts && typeof drafts === "object" ? drafts : {})
    .filter(([, value]) => typeof value?.target === "string" && value.target.includes("**"))
    .map(([id]) => id);
  const duplicates = values => values.filter((value, index) => values.indexOf(value) !== index);
  return {
    fileKeys: Object.keys(files || {}).sort(),
    sourceSegmentCount: sourceIds.length,
    outputSegmentCount: outputIds.length,
    missingOutputSegmentIds: sourceIds.filter(id => !outputSet.has(id)),
    unexpectedOutputSegmentIds: outputIds.filter(id => !sourceSet.has(id)),
    duplicateSourceSegmentIds: [...new Set(duplicates(sourceIds))],
    duplicateOutputSegmentIds: [...new Set(duplicates(outputIds))],
    headingCount: Array.isArray(segments) ? segments.filter(segment => segment?.type === "heading").length : 0,
    headingLevels: Array.isArray(segments)
      ? segments.filter(segment => segment?.type === "heading").map(segment => Number(segment?.headingLevel || 0))
      : [],
    sourceBoldSegmentIds,
    outputBoldSegmentIds,
    reconciliation,
  };
}

export function readScenarioFiles(rootDir, relativePaths = []) {
  return relativePaths.map((item) => path.resolve(rootDir, item));
}

export async function runDocumentScenario({
  client,
  scenarioId,
  scenarioName,
  rootDir,
  prompt,
  relativeFiles,
  timeoutMs,
  forceExactExtraction = false,
  onCompleted,
}) {
  const caseId = `temp_benchmark_${scenarioId}_${Date.now()}`;
  const files = readScenarioFiles(rootDir, relativeFiles);
  const uploadedDocuments = [];
  for (const filePath of files) {
    console.log(`[Benchmark:${scenarioId}] uploading ${path.basename(filePath)}`);
    const uploaded = await client.uploadDocument(caseId, filePath);
    console.log(`[Benchmark:${scenarioId}] uploaded ${path.basename(filePath)} as ${uploaded.id}`);
    let exactExtractionMs = null;
    let exactPayload = null;
    if (forceExactExtraction) {
      const extractionStartedAt = Date.now();
      console.log(`[Benchmark:${scenarioId}] requesting fresh exact extraction for ${uploaded.id}`);
      await client.rebuildExactDocument(uploaded.id);
      const deadline = Date.now() + timeoutMs;
      let lastProgressLogAt = 0;
      let consecutivePollFailures = 0;
      while (Date.now() < deadline) {
        try {
          exactPayload = await client.fetchDocumentText(uploaded.id, "exact");
          consecutivePollFailures = 0;
        } catch (error) {
          consecutivePollFailures += 1;
          console.warn(
            `[Benchmark:${scenarioId}] exact poll failed attempt=${consecutivePollFailures}: `
            + `${error instanceof Error ? error.message : String(error)}`
          );
          if (consecutivePollFailures >= 5) {
            throw new Error(
              `[exact-poll] ${error instanceof Error ? error.message : String(error)}`
            );
          }
          await new Promise(resolve => setTimeout(resolve, 2_000));
          continue;
        }
        if (
          exactPayload?.ready
          && exactPayload.partial === false
          && exactPayload.sourceParseMode === "exact"
          && typeof exactPayload.text === "string"
          && exactPayload.text.trim()
        ) break;
        if (Date.now() - lastProgressLogAt >= 30_000) {
          lastProgressLogAt = Date.now();
          console.log(
            `[Benchmark:${scenarioId}] exact extraction pending elapsedMs=${Date.now() - extractionStartedAt} `
            + `status=${exactPayload?.parseStatus || "unknown"} scope=${exactPayload?.sourceScope || "unknown"}`
          );
        }
        await new Promise(resolve => setTimeout(resolve, 2_000));
      }
      if (
        !exactPayload?.ready
        || exactPayload.partial !== false
        || exactPayload.sourceParseMode !== "exact"
        || typeof exactPayload.text !== "string"
        || !exactPayload.text.trim()
      ) {
        throw new Error(`Fresh exact extraction timed out for ${path.basename(filePath)}`);
      }
      exactExtractionMs = Date.now() - extractionStartedAt;
      console.log(
        `[Benchmark:${scenarioId}] exact extraction completed elapsedMs=${exactExtractionMs} `
        + `chars=${exactPayload.text.length}`
      );
    }
    uploadedDocuments.push({
      id: uploaded.id,
      filename: uploaded.filename,
      parseStatus: uploaded.parseStatus,
      parseStatusByMode: uploaded.parseStatusByMode || null,
      localPath: filePath,
      exactExtractionMs,
      exactExtractionAudit: exactPayload?.extractionAudit || null,
    });
  }

  const query = buildAttachmentQuery(prompt, caseId, uploadedDocuments);
  console.log(`[Benchmark:${scenarioId}] opening legal SSE stream`);
  const streamResult = await client.runLegalStream({
    query,
    caseId,
    timeoutMs,
  });
  console.log(
    `[Benchmark:${scenarioId}] legal SSE completed events=${streamResult.events.length} `
    + `done=${streamResult.ok}`
  );
  if (!streamResult.sessionId) {
    throw new Error(`Scenario "${scenarioName}" did not return sessionId.`);
  }

  const messages = await client.fetchSessionMessages(streamResult.sessionId);
  const assistant = getLastAssistantMessage(messages);
  let canvasAudit = null;
  if (assistant?.id && assistant?.content?.includes("__DRAFT_READY__")) {
    const canvasPayload = await client.fetchCanvasPayload(streamResult.sessionId, assistant.id);
    canvasAudit = buildCanvasAudit(canvasPayload?.files || {});
  }
  const payload = {
    scenarioId,
    scenarioName,
    caseId,
    prompt,
    query,
    sessionId: streamResult.sessionId,
    uploadedDocuments,
    stream: {
      ok: streamResult.ok,
      eventTypeCount: streamResult.eventTypeCount,
      eventCount: streamResult.events.length,
    },
    messages: {
      total: Array.isArray(messages) ? messages.length : 0,
      assistantContent: assistant?.content || "",
      assistantMessageId: assistant?.id || null,
      assistantCreatedAt: assistant?.createdAt || null,
    },
    canvasAudit,
  };

  if (typeof onCompleted === "function") {
    return onCompleted(payload, streamResult.events);
  }
  return payload;
}
