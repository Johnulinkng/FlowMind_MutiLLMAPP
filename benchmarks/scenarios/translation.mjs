import { runDocumentScenario } from "./common.mjs";

function summarizeProviderUsage(events) {
  const completed = (events || []).filter(event => (
    event?.type === "translation_prompt_audit" && event?.data?.phase === "completed"
  ));
  return {
    callCount: completed.length,
    promptTokens: completed.reduce((sum, event) => sum + (Number(event?.data?.promptTokens) || 0), 0),
    completionTokens: completed.reduce((sum, event) => sum + (Number(event?.data?.completionTokens) || 0), 0),
    totalTokens: completed.reduce((sum, event) => sum + (Number(event?.data?.totalTokens) || 0), 0),
    responseCost: completed.reduce((sum, event) => sum + (Number(event?.data?.responseCost) || 0), 0),
    models: [...new Set(completed.map(event => String(event?.data?.resolvedModel || "")).filter(Boolean))],
    providers: [...new Set(completed.map(event => String(event?.data?.provider || "")).filter(Boolean))],
  };
}

const translationScenario = {
  id: "translation",
  name: "Document Translation",
  async run({
    rootDir,
    client,
    streamTimeoutMs,
    attachmentFiles,
    freshExtraction,
    translationTargetLanguage,
    artifactOutputDir,
  }) {
    if (!Array.isArray(attachmentFiles) || attachmentFiles.length === 0) {
      throw new Error('Scenario "translation" requires explicit attachments via --attachments.');
    }
    const prompt = translationTargetLanguage
      ? `请将附件完整翻译成${translationTargetLanguage}，保持术语一致、表格、页眉页脚与页面结构。`
      : "请你帮我翻译一下这个文件。";
    return runDocumentScenario({
      client,
      scenarioId: "translation",
      scenarioName: "Document Translation",
      rootDir,
      prompt,
      relativeFiles: attachmentFiles,
      timeoutMs: streamTimeoutMs,
      forceExactExtraction: freshExtraction,
      artifactOutputDir,
      onCompleted(payload, events) {
        const resolvedTargetLanguages = [...new Set(
          (events || [])
            .filter(event => event?.type === "translation_prompt_audit" && event?.data?.targetLanguage)
            .map(event => String(event.data.targetLanguage)),
        )];
        return {
          ...payload,
          requestedTargetLanguage: translationTargetLanguage || null,
          resolvedTargetLanguages,
          providerUsage: summarizeProviderUsage(events),
          checks: {
            hasAssistantReply: payload.messages.assistantContent.trim().length > 0,
            hasDraftEvent: (payload.stream.eventTypeCount.draft_snapshot || 0) > 0
              || (payload.stream.eventTypeCount.content_chunk || 0) > 0
              || (payload.stream.eventTypeCount.vfs_patch || 0) > 0,
            hasResolvedTargetLanguage: resolvedTargetLanguages.length === 1,
            segmentReconciliationPassed: payload.canvasAudit?.reconciliation?.status === "passed",
            segmentSetsMatch: Boolean(payload.canvasAudit)
              && payload.canvasAudit.missingOutputSegmentIds.length === 0
              && payload.canvasAudit.unexpectedOutputSegmentIds.length === 0
              && payload.canvasAudit.duplicateSourceSegmentIds.length === 0
              && payload.canvasAudit.duplicateOutputSegmentIds.length === 0,
            preservedHeadingStructure: Number(payload.canvasAudit?.headingCount || 0) > 0,
            preservedBoldEmphasis: (payload.canvasAudit?.sourceBoldSegmentIds || []).every(
              id => (payload.canvasAudit?.outputBoldSegmentIds || []).includes(id)
            ),
          },
        };
      },
    });
  },
};

export default translationScenario;
