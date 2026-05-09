import { buildAttachmentQuery, getLastAssistantMessage, runDocumentScenario } from "./common.mjs";

const OA_OPTIONS_BLOCK_REGEX = /```json:oa_options\s*\n([\s\S]*?)\n```/;
const DEFAULT_OPTION_LABEL_PREFIX = "策略";

function parseOaOptions(assistantContent) {
  const text = String(assistantContent || "");
  const matched = text.match(OA_OPTIONS_BLOCK_REGEX);
  let parsedOptions = null;
  if (matched?.[1]) {
    try {
      parsedOptions = JSON.parse(matched[1]);
    } catch {
      parsedOptions = null;
    }
  }

  const options = Array.isArray(parsedOptions?.options)
    ? parsedOptions.options.map((item, index) => ({
      id: String(item?.id || `option_${index + 1}`),
      label: String(item?.label || `${DEFAULT_OPTION_LABEL_PREFIX}${index + 1}`),
      description: String(item?.description || ""),
      risk: String(item?.risk || ""),
      prompt: String(item?.prompt || ""),
    }))
    : [];

  return {
    matched,
    parsedOptions,
    options,
  };
}

function buildStrategyFollowupPrompt(option, index, total) {
  const normalizedPrompt = String(option?.prompt || "").trim();
  if (normalizedPrompt) {
    return normalizedPrompt;
  }
  return [
    `请继续同一个 OA 分析，当前选择第${index + 1}/${total}个策略。`,
    `策略ID: ${option.id}`,
    `策略名称: ${option.label}`,
    option.description ? `策略说明: ${option.description}` : "",
    option.risk ? `风险提示: ${option.risk}` : "",
    "",
    "请输出该策略对应的一版完整答复稿（Markdown），至少包含：",
    "1) 答复总体思路",
    "2) 针对权利要求的修改建议",
    "3) 风险与适用场景",
    "",
    "不要再次输出策略选项列表。",
  ].filter(Boolean).join("\n");
}

async function runStrategyFollowups({
  client,
  caseId,
  seedSessionId,
  timeoutMs,
  uploadedDocuments,
  options,
}) {
  const strategyRuns = [];
  let activeSessionId = seedSessionId;

  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    const prompt = buildStrategyFollowupPrompt(option, i, options.length);
    const hasAttachments = Array.isArray(uploadedDocuments) && uploadedDocuments.length > 0;
    const query = hasAttachments
      ? buildAttachmentQuery(prompt, caseId, uploadedDocuments)
      : prompt;
    try {
      const streamResult = await client.runLegalStream({
        query,
        caseId,
        sessionId: activeSessionId,
        timeoutMs,
      });
      if (streamResult.sessionId) {
        activeSessionId = streamResult.sessionId;
      }

      const resolvedSessionId = streamResult.sessionId || activeSessionId;
      if (!resolvedSessionId) {
        throw new Error(`Strategy "${option.id}" did not return sessionId.`);
      }

      const messages = await client.fetchSessionMessages(resolvedSessionId);
      const assistant = getLastAssistantMessage(messages);
      strategyRuns.push({
        option,
        query,
        stream: {
          ok: streamResult.ok,
          sessionId: resolvedSessionId,
          eventTypeCount: streamResult.eventTypeCount,
          eventCount: streamResult.events.length,
        },
        messages: {
          total: Array.isArray(messages) ? messages.length : 0,
          assistantContent: assistant?.content || "",
          assistantMessageId: assistant?.id || null,
          assistantCreatedAt: assistant?.createdAt || null,
        },
      });
    } catch (error) {
      strategyRuns.push({
        option,
        query,
        stream: {
          ok: false,
          sessionId: activeSessionId || null,
          eventTypeCount: {},
          eventCount: 0,
        },
        messages: {
          total: 0,
          assistantContent: "",
          assistantMessageId: null,
          assistantCreatedAt: null,
        },
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return strategyRuns;
}

const oaScenario = {
  id: "oa",
  name: "Office Action Analysis",
  async run({ rootDir, client, streamTimeoutMs, attachmentFiles }) {
    if (!Array.isArray(attachmentFiles) || attachmentFiles.length === 0) {
      throw new Error('Scenario "oa" requires explicit attachments via --attachments.');
    }
    return runDocumentScenario({
      client,
      scenarioId: "oa",
      scenarioName: "Office Action Analysis",
      rootDir,
      prompt: "请分析这份审查意见通知书，并给出2-3个可选答复策略。",
      relativeFiles: attachmentFiles,
      timeoutMs: streamTimeoutMs,
      async onCompleted(payload) {
        const parsed = parseOaOptions(payload.messages.assistantContent);
        const optionsCount = parsed.options.length;
        const strategyRuns = await runStrategyFollowups({
          client,
          caseId: payload.caseId,
          seedSessionId: payload.sessionId,
          timeoutMs: streamTimeoutMs,
          uploadedDocuments: payload.uploadedDocuments,
          options: parsed.options,
        });
        const strategyStreamOkCount = strategyRuns.filter((item) => item?.stream?.ok === true).length;
        const strategyReplyCount = strategyRuns.filter((item) => {
          const content = item?.messages?.assistantContent;
          return typeof content === "string" && content.trim().length > 0;
        }).length;

        return {
          ...payload,
          oaOptions: parsed.parsedOptions,
          strategyRuns,
          checks: {
            hasAssistantReply: payload.messages.assistantContent.trim().length > 0,
            hasOaOptionsBlock: Boolean(parsed.matched),
            hasAtLeastTwoOptions: optionsCount >= 2,
            hasStrategyRuns: optionsCount > 0 && strategyRuns.length === optionsCount,
            allStrategyStreamsOk: optionsCount > 0 && strategyStreamOkCount === optionsCount,
            allStrategyReplies: optionsCount > 0 && strategyReplyCount === optionsCount,
          },
          metrics: {
            optionsCount,
            strategyRunsCount: strategyRuns.length,
            strategyStreamOkCount,
            strategyReplyCount,
          },
        };
      },
    });
  },
};

export default oaScenario;
