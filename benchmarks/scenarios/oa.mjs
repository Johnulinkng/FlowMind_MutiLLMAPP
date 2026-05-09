import { runDocumentScenario } from "./common.mjs";

const OA_OPTIONS_BLOCK_REGEX = /```json:oa_options\s*\n([\s\S]*?)\n```/;

const oaScenario = {
  id: "oa",
  name: "Office Action Analysis",
  async run({ rootDir, client, streamTimeoutMs }) {
    return runDocumentScenario({
      client,
      scenarioId: "oa",
      scenarioName: "Office Action Analysis",
      rootDir,
      prompt: "请分析这份审查意见通知书，并给出2-3个可选答复策略。",
      relativeFiles: ["benchmarks/fixtures/oa-notice-sample.txt"],
      timeoutMs: streamTimeoutMs,
      onCompleted(payload) {
        const text = payload.messages.assistantContent || "";
        const matched = text.match(OA_OPTIONS_BLOCK_REGEX);
        let parsedOptions = null;
        if (matched?.[1]) {
          try {
            parsedOptions = JSON.parse(matched[1]);
          } catch {
            parsedOptions = null;
          }
        }
        const optionsCount = Array.isArray(parsedOptions?.options) ? parsedOptions.options.length : 0;
        return {
          ...payload,
          oaOptions: parsedOptions,
          checks: {
            hasAssistantReply: text.trim().length > 0,
            hasOaOptionsBlock: Boolean(matched),
            hasAtLeastTwoOptions: optionsCount >= 2,
          },
          metrics: {
            optionsCount,
          },
        };
      },
    });
  },
};

export default oaScenario;
