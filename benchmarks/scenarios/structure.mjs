import path from "node:path";
import { readScenarioFiles } from "./common.mjs";

const POLL_MS = 2_000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function auditStructure(filename, text) {
  const lines = String(text || "").replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const headings = lines.filter(line => {
    const trimmed = line.trimStart();
    return trimmed.startsWith("# ") || trimmed.startsWith("## ") || trimmed.startsWith("### ");
  });
  const knownDecorativeNoise = path.basename(filename).includes("对比文件1") ? ["SooPAT", "www.soopat.com"] : [];
  return {
    filename: path.basename(filename),
    characterCount: String(text || "").length,
    headingCount: headings.length,
    headingSamples: headings.slice(0, 12),
    leakedDecorativeNoise: knownDecorativeNoise.filter(value => String(text || "").includes(value)),
  };
}

const structureScenario = {
  id: "structure",
  name: "Document Structure Extraction",
  async run({ rootDir, client, streamTimeoutMs, attachmentFiles }) {
    if (!Array.isArray(attachmentFiles) || attachmentFiles.length < 2) {
      throw new Error('Scenario "structure" requires at least two templates via --attachments.');
    }
    const caseId = `temp_benchmark_structure_${Date.now()}`;
    const files = readScenarioFiles(rootDir, attachmentFiles);
    const documents = [];
    for (const filePath of files) {
      const uploaded = await client.uploadDocument(caseId, filePath);
      await client.rebuildExactDocument(uploaded.id);
      const deadline = Date.now() + streamTimeoutMs;
      let payload = null;
      while (Date.now() < deadline) {
        payload = await client.fetchDocumentText(uploaded.id, "exact");
        if (
          payload?.ready
          && payload.partial === false
          && payload.sourceParseMode === "exact"
          && typeof payload.text === "string"
          && payload.text.trim()
        ) break;
        await sleep(POLL_MS);
      }
      if (
        !payload?.ready
        || payload.partial !== false
        || payload.sourceParseMode !== "exact"
        || typeof payload.text !== "string"
        || !payload.text.trim()
      ) {
        throw new Error(`Exact structure extraction timed out for ${path.basename(filePath)}`);
      }
      documents.push({
        ...auditStructure(filePath, payload.text),
        extractionAudit: payload.extractionAudit || null,
      });
    }
    return {
      scenarioId: "structure",
      scenarioName: "Document Structure Extraction",
      requiresStream: false,
      caseId,
      documents,
      checks: {
        allDocumentsExtracted: documents.every(document => document.characterCount >= 100),
        allDocumentsHaveHeadings: documents.every(document => document.headingCount > 0),
        decorativeNoiseRemoved: documents.every(document => document.leakedDecorativeNoise.length === 0),
      },
    };
  },
};

export default structureScenario;
