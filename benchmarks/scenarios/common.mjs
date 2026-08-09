import fsp from "node:fs/promises";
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

function summarizeExactLayout(layout) {
  const pages = Array.isArray(layout?.pages) ? layout.pages : [];
  const blocks = pages.flatMap(page => Array.isArray(page?.blocks) ? page.blocks : []);
  return {
    source: typeof layout?.source === "string" ? layout.source : null,
    pageCount: pages.length,
    blockCount: blocks.length,
    translatableBlockCount: blocks.filter(block => block?.translate === true).length,
    preservedVisualBlockCount: blocks.filter(block => (
      ["barcode", "figure", "formula"].includes(String(block?.kind || ""))
    )).length,
    rotatedBlockCount: blocks.filter(block => Number(block?.rotation || 0) !== 0).length,
    boldBlockCount: blocks.filter(block => block?.style?.bold === true).length,
    titleOrHeadingBlockCount: blocks.filter(block => (
      ["title", "heading"].includes(String(block?.kind || ""))
    )).length,
    tableCellCount: blocks.filter(block => (
      block?.kind === "table" && block?.tableCell?.tableId
    )).length,
    tableCount: new Set(
      blocks.map(block => String(block?.tableCell?.tableId || "")).filter(Boolean),
    ).size,
    headerBlockCount: blocks.filter(block => block?.kind === "header").length,
    footerBlockCount: blocks.filter(block => block?.kind === "footer").length,
    figureTextBlockCount: blocks.filter(block => block?.kind === "figure_text").length,
  };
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
  const layout = parseJson("translation_layout.json", null);
  const layoutPages = Array.isArray(layout?.pages) ? layout.pages : [];
  const layoutBlocks = layoutPages.flatMap(page => Array.isArray(page?.blocks) ? page.blocks : []);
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
    layout: {
      present: layoutPages.length > 0,
      pageCount: layoutPages.length,
      blockCount: layoutBlocks.length,
      translatedBlockCount: layoutBlocks.filter(block => Boolean(block?.segmentId)).length,
      preservedVisualBlockCount: layoutBlocks.filter(block => (
        ["barcode", "figure", "formula"].includes(String(block?.kind || ""))
      )).length,
      rotatedBlockCount: layoutBlocks.filter(block => Number(block?.rotation || 0) !== 0).length,
      boldBlockCount: layoutBlocks.filter(block => block?.style?.bold === true).length,
      titleOrHeadingBlockCount: layoutBlocks.filter(block => (
        ["title", "heading"].includes(String(block?.kind || ""))
      )).length,
      tableCellCount: layoutBlocks.filter(block => (
        block?.kind === "table" && block?.tableCell?.tableId
      )).length,
      tableCount: new Set(
        layoutBlocks.map(block => String(block?.tableCell?.tableId || "")).filter(Boolean),
      ).size,
      headerBlockCount: layoutBlocks.filter(block => block?.kind === "header").length,
      footerBlockCount: layoutBlocks.filter(block => block?.kind === "footer").length,
      figureTextBlockCount: layoutBlocks.filter(block => block?.kind === "figure_text").length,
    },
  };
}

async function verifyTranslationStructuredExports(
  client,
  caseId,
  files,
  artifactOutputDir = "",
) {
  const { default: PizZip } = await import("pizzip");
  const parseJson = (name, fallback) => {
    try {
      return JSON.parse(files?.[name] || JSON.stringify(fallback));
    } catch {
      return fallback;
    }
  };
  const layout = parseJson("translation_layout.json", null);
  const drafts = parseJson("draft_segments.json", {});
  const pages = Array.isArray(layout?.pages) ? layout.pages : [];
  if (!layout?.docId || pages.length === 0) {
    return {
      checked: false,
      reason: !layout?.docId ? "layout_doc_id_missing" : "layout_pages_missing",
    };
  }
  const targets = Object.fromEntries(
    Object.entries(drafts && typeof drafts === "object" ? drafts : {})
      .filter(([segmentId, value]) => segmentId && typeof value?.target === "string")
      .map(([segmentId, value]) => [segmentId, value.target]),
  );
  const blockTargets = Object.fromEntries(
    pages.flatMap(page =>
      (Array.isArray(page?.blocks) ? page.blocks : [])
        .filter(block => block?.id && block?.segmentId && typeof targets[block.segmentId] === "string")
        .map(block => [block.id, targets[block.segmentId]]),
    ),
  );
  const exportBody = {
    draftContent: Object.values(targets).join("\n\n"),
    translationLayoutDocId: layout.docId,
    translationTargets: targets,
    translationBlockTargets: blockTargets,
  };
  const docx = await client.requestBuffer(
    `/api/v1/cases/${encodeURIComponent(caseId)}/export/docx`,
    { method: "POST", body: exportBody },
  );
  const pdf = await client.requestBuffer(
    `/api/v1/cases/${encodeURIComponent(caseId)}/export/pdf`,
    { method: "POST", body: exportBody },
  );
  const zip = new PizZip(docx.buffer);
  const fileNames = Object.keys(zip.files);
  const documentXml = zip.file("word/document.xml")?.asText() || "";
  const headerXml = fileNames
    .filter(name => name.startsWith("word/header") && name.endsWith(".xml"))
    .map(name => zip.file(name)?.asText() || "");
  const footerXml = fileNames
    .filter(name => name.startsWith("word/footer") && name.endsWith(".xml"))
    .map(name => zip.file(name)?.asText() || "");
  let docxPath = "";
  let pdfPath = "";
  if (artifactOutputDir) {
    await fsp.mkdir(artifactOutputDir, { recursive: true });
    docxPath = path.join(artifactOutputDir, `${caseId}.docx`);
    pdfPath = path.join(artifactOutputDir, `${caseId}.pdf`);
    await Promise.all([
      fsp.writeFile(docxPath, docx.buffer),
      fsp.writeFile(pdfPath, pdf.buffer),
    ]);
  }
  return {
    checked: true,
    docxBytes: docx.buffer.length,
    docxSignature: docx.buffer.subarray(0, 2).toString("ascii") === "PK",
    docxHasNativeTable: documentXml.includes("<w:tbl"),
    docxHeaderPartCount: headerXml.length,
    docxFooterPartCount: footerXml.length,
    docxHeaderHasLiveText: headerXml.some(xml => xml.includes("<w:t")),
    docxFooterHasLiveText: footerXml.some(xml => xml.includes("<w:t")),
    docxHeaderDrawingPartCount: headerXml.filter(xml => xml.includes("<w:drawing")).length,
    docxFooterDrawingPartCount: footerXml.filter(xml => xml.includes("<w:drawing")).length,
    pdfBytes: pdf.buffer.length,
    pdfSignature: pdf.buffer.subarray(0, 4).toString("ascii") === "%PDF",
    docxPath,
    pdfPath,
  };
}

async function verifyTranslationMediaDelivery(client, caseId, files) {
  const parseJson = (name, fallback) => {
    try {
      return JSON.parse(files?.[name] || JSON.stringify(fallback));
    } catch {
      return fallback;
    }
  };
  const layout = parseJson("translation_layout.json", null);
  const drafts = parseJson("draft_segments.json", {});
  const pages = Array.isArray(layout?.pages) ? layout.pages : [];
  const mediaKinds = new Set(["figure", "formula", "barcode"]);
  const mediaCandidates = pages
    .flatMap(page => (Array.isArray(page?.blocks) ? page.blocks : []).map(block => ({ page, block })))
    .filter(({ block }) => mediaKinds.has(String(block?.kind || "")));
  if (!layout?.docId || mediaCandidates.length === 0) {
    return {
      checked: false,
      reason: !layout?.docId ? "layout_doc_id_missing" : "preserved_media_missing",
    };
  }

  const encodedDocId = encodeURIComponent(layout.docId);
  const targets = Object.fromEntries(
    Object.entries(drafts && typeof drafts === "object" ? drafts : {})
      .filter(([segmentId, value]) => segmentId && typeof value?.target === "string")
      .map(([segmentId, value]) => [segmentId, value.target]),
  );
  const blockTargets = Object.fromEntries(
    pages.flatMap(page =>
      (Array.isArray(page?.blocks) ? page.blocks : [])
        .filter(block => block?.id && block?.segmentId && typeof targets[block.segmentId] === "string")
        .map(block => [block.id, targets[block.segmentId]]),
    ),
  );
  const orderedMediaCandidates = [...mediaCandidates].sort((left, right) => {
    const hasTranslatedFigureText = ({ page }) => page.blocks.some(
      block => block?.kind === "figure_text" && block?.segmentId && targets[block.segmentId],
    );
    return Number(hasTranslatedFigureText(right)) - Number(hasTranslatedFigureText(left));
  });
  let mediaDelivery = null;
  let mediaDeliveryError = "";
  let candidatesTried = 0;
  for (const media of orderedMediaCandidates.slice(0, 20)) {
    candidatesTried += 1;
    try {
      const imagePath = `/api/v1/documents/${encodedDocId}/pages/${media.page.pageNumber}/blocks/${encodeURIComponent(media.block.id)}/image`;
      const image = await client.requestBuffer(imagePath, { method: "GET" });
      const translatedImage = await client.requestBuffer(
        `/api/v1/documents/${encodedDocId}/pages/${media.page.pageNumber}/blocks/${encodeURIComponent(media.block.id)}/translated-image`,
        {
          method: "POST",
          body: {
            translationTargets: targets,
            translationBlockTargets: blockTargets,
          },
        },
      );
      const imageIsPng =
        image.buffer.length >= 24
        && image.buffer.readUInt32BE(0) === 0x89504e47
        && image.contentType.includes("image/png");
      const translatedImageIsPng =
        translatedImage.buffer.length >= 24
        && translatedImage.buffer.readUInt32BE(0) === 0x89504e47
        && translatedImage.contentType.includes("image/png");
      mediaDelivery = {
        media,
        image,
        translatedImage,
        imageIsPng,
        translatedImageIsPng,
      };
      if (imageIsPng && translatedImageIsPng && !translatedImage.buffer.equals(image.buffer)) break;
    } catch (error) {
      mediaDeliveryError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!mediaDelivery) {
    return {
      checked: false,
      reason: "media_delivery_failed",
      candidatesTried,
      error: mediaDeliveryError,
    };
  }
  const {
    media,
    image,
    translatedImage,
    imageIsPng,
    translatedImageIsPng,
  } = mediaDelivery;
  const headerBand = await client.requestBuffer(
    `/api/v1/documents/${encodedDocId}/pages/${media.page.pageNumber}/bands/header/image`,
    { method: "GET" },
  );
  const footerBand = await client.requestBuffer(
    `/api/v1/documents/${encodedDocId}/pages/${media.page.pageNumber}/bands/footer/image`,
    { method: "GET" },
  );
  const headerBandIsPng = headerBand.buffer.length >= 24
    && headerBand.buffer.readUInt32BE(0) === 0x89504e47;
  const footerBandIsPng = footerBand.buffer.length >= 24
    && footerBand.buffer.readUInt32BE(0) === 0x89504e47;
  const exportBody = {
    draftContent: Object.values(targets).join("\n\n"),
    translationLayoutDocId: layout.docId,
    translationTargets: targets,
    translationBlockTargets: blockTargets,
  };
  const docx = await client.requestBuffer(
    `/api/v1/cases/${encodeURIComponent(caseId)}/export/docx`,
    { method: "POST", body: exportBody },
  );
  const pdf = await client.requestBuffer(
    `/api/v1/cases/${encodeURIComponent(caseId)}/export/pdf`,
    { method: "POST", body: exportBody },
  );

  return {
    checked: true,
    blockId: media.block.id,
    blockKind: media.block.kind,
    pageNumber: media.page.pageNumber,
    candidatesTried,
    imageBytes: image.buffer.length,
    imageEndpointPng: imageIsPng,
    translatedImageBytes: translatedImage.buffer.length,
    translatedImageEndpointPng: translatedImageIsPng,
    translatedImageDiffers: !translatedImage.buffer.equals(image.buffer),
    headerBandEndpointPng: headerBandIsPng,
    footerBandEndpointPng: footerBandIsPng,
    docxBytes: docx.buffer.length,
    docxSignature: docx.buffer.subarray(0, 2).toString("ascii") === "PK",
    docxHasMediaEntry: docx.buffer.includes(Buffer.from("word/media/")),
    pdfBytes: pdf.buffer.length,
    pdfSignature: pdf.buffer.subarray(0, 4).toString("ascii") === "%PDF",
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
  artifactOutputDir = "",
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
      exactLayout: summarizeExactLayout(exactPayload?.layout),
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
    if (scenarioId === "translation" && canvasAudit?.layout?.present && artifactOutputDir) {
      canvasAudit.structuredExports = await verifyTranslationStructuredExports(
        client,
        caseId,
        canvasPayload?.files || {},
        artifactOutputDir,
      );
      canvasAudit.mediaDelivery = await verifyTranslationMediaDelivery(
        client,
        caseId,
        canvasPayload?.files || {},
      );
    }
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
      documentParseModes: streamResult.events
        .filter(event => event?.type === "document_parse_mode")
        .map(event => event?.data)
        .filter(Boolean),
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
