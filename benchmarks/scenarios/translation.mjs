import { runDocumentScenario } from "./common.mjs";

const translationScenario = {
  id: "translation",
  name: "Document Translation",
  async run({ rootDir, client, streamTimeoutMs, attachmentFiles }) {
    if (!Array.isArray(attachmentFiles) || attachmentFiles.length === 0) {
      throw new Error('Scenario "translation" requires explicit attachments via --attachments.');
    }
    return runDocumentScenario({
      client,
      scenarioId: "translation",
      scenarioName: "Document Translation",
      rootDir,
      prompt: "请将附件完整翻译成中文，保持术语一致与段落结构。",
      relativeFiles: attachmentFiles,
      timeoutMs: streamTimeoutMs,
      onCompleted(payload) {
        return {
          ...payload,
          checks: {
            hasAssistantReply: payload.messages.assistantContent.trim().length > 0,
            hasDraftEvent: (payload.stream.eventTypeCount.draft_snapshot || 0) > 0
              || (payload.stream.eventTypeCount.content_chunk || 0) > 0,
          },
        };
      },
    });
  },
};

export default translationScenario;
