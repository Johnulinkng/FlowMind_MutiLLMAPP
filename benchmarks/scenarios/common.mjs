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
  onCompleted,
}) {
  const caseId = `temp_benchmark_${scenarioId}_${Date.now()}`;
  const files = readScenarioFiles(rootDir, relativeFiles);
  const uploadedDocuments = [];
  for (const filePath of files) {
    const uploaded = await client.uploadDocument(caseId, filePath);
    uploadedDocuments.push({
      id: uploaded.id,
      filename: uploaded.filename,
      parseStatus: uploaded.parseStatus,
      parseStatusByMode: uploaded.parseStatusByMode || null,
      localPath: filePath,
    });
  }

  const query = buildAttachmentQuery(prompt, caseId, uploadedDocuments);
  const streamResult = await client.runLegalStream({
    query,
    caseId,
    timeoutMs,
  });
  if (!streamResult.sessionId) {
    throw new Error(`Scenario "${scenarioName}" did not return sessionId.`);
  }

  const messages = await client.fetchSessionMessages(streamResult.sessionId);
  const assistant = getLastAssistantMessage(messages);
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
  };

  if (typeof onCompleted === "function") {
    return onCompleted(payload, streamResult.events);
  }
  return payload;
}
