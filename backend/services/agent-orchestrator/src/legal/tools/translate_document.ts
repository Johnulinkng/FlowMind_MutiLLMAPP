import type { TranslationSegmentMeta } from "@flowmind/contracts";
import { Tool } from "./index";
import { getBus } from "../stream/agent-bus";
import { globalVFS } from "../middleware/filesystem";
import { runSegmentedTranslation } from "../tasks/segmented-translation";
import { triggerTranslationQA } from "../tasks/translation-qa";

const SOURCE_WAIT_TIMEOUT_MS = Number(process.env.TRANSLATION_SOURCE_WAIT_TIMEOUT_MS || 8000);
const SOURCE_WAIT_POLL_MS = Number(process.env.TRANSLATION_SOURCE_WAIT_POLL_MS || 100);

async function waitForSourceText(timeoutMs = SOURCE_WAIT_TIMEOUT_MS, pollMs = SOURCE_WAIT_POLL_MS): Promise<string> {
    const started = Date.now();
    while (Date.now() - started <= timeoutMs) {
        const source = globalVFS.read("source.txt") ?? "";
        if (source.trim().length > 0) return source;
        await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return "";
}

export const translate_document: Tool = {
    name: "translate_document",
    description: "用户要求翻译文件时必须首选使用此工具。该工具会执行完整的分段翻译流水线并自动写入 draft.txt。",
    execute: async (args) => {
        const { __threadId, __parseMode, __intent } = args;
        const bus = __threadId ? getBus(__threadId) : undefined;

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

        let targetLanguage = typeof args.__translationTargetLanguage === "string" && args.__translationTargetLanguage.trim()
            ? args.__translationTargetLanguage.trim()
            : "";
        
        const hasChineseText = /[\u4e00-\u9fa5]/.test(source);
        const userQuery = typeof args.__currentUserQuery === "string" ? args.__currentUserQuery : "";
        const isBilingualRequested = /中英|英中|对齐|双语|bilingual/i.test(userQuery);

        if (isBilingualRequested) {
            targetLanguage = hasChineseText ? "en" : "zh";
        } else if (!targetLanguage) {
            targetLanguage = hasChineseText ? "en" : "zh";
        } else if (targetLanguage === "zh" && hasChineseText) {
            const strictTranslateToChinese = /翻译成?中文|译成?中文|转成?中文/i.test(userQuery);
            if (!strictTranslateToChinese) {
                targetLanguage = "en";
            }
        } else if (targetLanguage === "en" && !hasChineseText) {
            const strictTranslateToEnglish = /翻译成?英文|译成?英文|转成?英文|translate to english/i.test(userQuery);
            if (!strictTranslateToEnglish) {
                targetLanguage = "zh";
            }
        }

        const result = await runSegmentedTranslation(source, __threadId, {
            scopeInstruction: typeof args.__currentUserQuery === "string" ? args.__currentUserQuery : undefined,
            glossary: Array.isArray(args.__translationTerminology) ? args.__translationTerminology : [],
            targetLanguage: targetLanguage,
        });
        const selectedSource = result.segments
            .slice()
            .sort((a, b) => a.order - b.order)
            .map((segment) => segment.source)
            .join("\n\n")
            .trim();
        if (selectedSource) {
            globalVFS.write("source.txt", selectedSource);
            bus?.emit_vfs("source.txt", selectedSource);
        }
        globalVFS.write("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        globalVFS.write("draft.txt", result.draft);
        bus?.emit_vfs("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        bus?.emit_vfs("draft.txt", result.draft);

        const meta: TranslationSegmentMeta[] = result.segments.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type,
            source: s.source,
            pageNumber: s.pageNumber,
        }));
        globalVFS.write("segments.json", JSON.stringify(meta, null, 2));
        bus?.emit_vfs("segments.json", JSON.stringify(meta, null, 2));

        bus?.emit_draft_snapshot(result.draft);

        if (!args.__isFastPath) {
            triggerTranslationQA(__threadId, targetLanguage).catch((err) => {
                console.error(`[translate_document] QA async trigger failed: ${err.message}`);
            });
        }

        return {
            status: "translated",
            artifact: "draft.txt",
            segmentCount: result.segments.length,
            draft: result.draft,
            pipeline: "segmented_translation",
        };
    }
};
