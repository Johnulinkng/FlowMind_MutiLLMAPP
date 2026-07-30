import { runDocumentScenario } from "./common.mjs";

const oaRoutingScenario = {
  id: "oa-routing",
  name: "Office Action Fast-Path Routing",
  async run({ rootDir, client, streamTimeoutMs, attachmentFiles }) {
    if (!Array.isArray(attachmentFiles) || attachmentFiles.length === 0) {
      throw new Error('Scenario "oa-routing" requires explicit attachments via --attachments.');
    }

    return runDocumentScenario({
      client,
      scenarioId: "oa-routing",
      scenarioName: "Office Action Fast-Path Routing",
      rootDir,
      prompt: "请分析附件中的专利审查意见，先给出可选答复策略和主要依据。",
      relativeFiles: attachmentFiles,
      timeoutMs: streamTimeoutMs,
      onCompleted(payload) {
        const routing = payload.stream.documentParseModes.at(-1) || null;
        return {
          ...payload,
          routing,
          checks: {
            hasAssistantReply: payload.messages.assistantContent.trim().length > 0,
            classifiedAsOa: ["patent_oa_strategy", "patent_oa_draft"].includes(routing?.intent),
            usesFastContentPath: routing?.parseMode === "default",
            didNotRequestExactExtraction: payload.uploadedDocuments.every(
              document => document.exactExtractionMs === null,
            ),
          },
        };
      },
    });
  },
};

export default oaRoutingScenario;
