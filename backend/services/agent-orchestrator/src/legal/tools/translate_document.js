"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.translate_document = void 0;
const agent_bus_1 = require("../stream/agent-bus");
const filesystem_1 = require("../middleware/filesystem");
const segmented_translation_1 = require("../tasks/segmented-translation");
const SOURCE_WAIT_TIMEOUT_MS = Number(process.env.TRANSLATION_SOURCE_WAIT_TIMEOUT_MS || 8000);
const SOURCE_WAIT_POLL_MS = Number(process.env.TRANSLATION_SOURCE_WAIT_POLL_MS || 100);
async function waitForSourceText(timeoutMs = SOURCE_WAIT_TIMEOUT_MS, pollMs = SOURCE_WAIT_POLL_MS) {
    const started = Date.now();
    while (Date.now() - started <= timeoutMs) {
        const source = filesystem_1.globalVFS.read("source.txt") ?? "";
        if (source.trim().length > 0)
            return source;
        await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return "";
}
exports.translate_document = {
    name: "translate_document",
    description: "用户要求翻译文件时必须首选使用此工具。该工具会执行完整的分段翻译流水线并自动写入 draft.txt。",
    execute: async (args) => {
        const { __threadId, __parseMode, __intent } = args;
        const bus = __threadId ? (0, agent_bus_1.getBus)(__threadId) : undefined;
        // Signal the frontend to open the translation canvas
        bus?.emit_canvas_intent("translation");
        if (!__threadId) {
            return { error: "threadId is required for streaming segmented translation." };
        }
        if (__parseMode !== "exact") {
            const reason = `TRANSLATION_BLOCKED_BY_INTENT: parseMode=${String(__parseMode || "unknown")}, intent=${String(__intent || "unknown")}`;
            bus?.emit_translation_failed(reason, []);
            bus?.emit("event", {
                type: "agent_status",
                data: {
                    agent: "assistant",
                    status: "error",
                    code: "TRANSLATION_BLOCKED_BY_INTENT",
                    message: "Translation is blocked because intent did not route to exact parse mode.",
                    ts: Date.now(),
                },
            });
            return {
                error: "Translation is blocked by intent policy (parseMode must be exact).",
                code: "TRANSLATION_BLOCKED_BY_INTENT",
                fatal: true,
            };
        }
        const source = await waitForSourceText();
        if (!source || source.trim().length === 0) {
            bus?.emit_translation_failed(`source.txt wait timeout (${SOURCE_WAIT_TIMEOUT_MS}ms)`, []);
            return { error: `source.txt wait timeout (${SOURCE_WAIT_TIMEOUT_MS}ms). Cannot start segmented translation pipeline.` };
        }
        const result = await (0, segmented_translation_1.runSegmentedTranslation)(source, __threadId, {
            scopeInstruction: typeof args.__currentUserQuery === "string" ? args.__currentUserQuery : undefined,
            glossary: Array.isArray(args.__translationTerminology) ? args.__translationTerminology : [],
            targetLanguage: args.__translationTargetLanguage === "zh" || args.__translationTargetLanguage === "en"
                ? args.__translationTargetLanguage
                : undefined,
        });
        const selectedSource = result.segments
            .slice()
            .sort((a, b) => a.order - b.order)
            .map((segment) => segment.source)
            .join("\n\n")
            .trim();
        if (selectedSource) {
            filesystem_1.globalVFS.write("source.txt", selectedSource);
            bus?.emit_vfs("source.txt", selectedSource);
        }
        filesystem_1.globalVFS.write("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        filesystem_1.globalVFS.write("draft.txt", result.draft);
        bus?.emit_vfs("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        bus?.emit_vfs("draft.txt", result.draft);
        const meta = result.segments.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type,
            source: s.source,
            pageNumber: s.pageNumber,
        }));
        filesystem_1.globalVFS.write("segments.json", JSON.stringify(meta, null, 2));
        bus?.emit_vfs("segments.json", JSON.stringify(meta, null, 2));
        bus?.emit_draft_snapshot(result.draft);
        return {
            status: "translated",
            artifact: "draft.txt",
            segmentCount: result.segments.length,
            draft: result.draft,
            pipeline: "segmented_translation",
        };
    }
};
