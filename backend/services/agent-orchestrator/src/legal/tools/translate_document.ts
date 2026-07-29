import type { TranslationLayoutDocument, TranslationSegmentMeta } from "@flowmind/contracts";
import { Tool } from "./index";
import { getBus } from "../stream/agent-bus";
import { globalVFS } from "../middleware/filesystem";
import { runSegmentedTranslation } from "../tasks/segmented-translation";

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



        // The caller already owns the exact extracted text. Passing it directly
        // avoids an 8-second cross-container VFS polling race; polling remains a
        // compatibility fallback for older callers.
        const directSource = typeof args.__sourceText === "string" ? args.__sourceText : "";
        const source = directSource.trim() ? directSource : await waitForSourceText();
        if (!source || source.trim().length === 0) {
            bus?.emit_translation_failed(`source.txt wait timeout (${SOURCE_WAIT_TIMEOUT_MS}ms)`, []);
            return { error: `source.txt wait timeout (${SOURCE_WAIT_TIMEOUT_MS}ms). Cannot start segmented translation pipeline.` };
        }

        let targetLanguage = typeof args.__translationTargetLanguage === "string" && args.__translationTargetLanguage.trim()
            ? args.__translationTargetLanguage.trim()
            : "";
        
        if (!targetLanguage) targetLanguage = /[\u3400-\u9fff]/.test(source) ? "en" : "zh";

        const checkpointPrefix = typeof args.__translationCheckpointPrefix === "string"
            ? args.__translationCheckpointPrefix.replace(/\/+$/, "").trim()
            : "";
        const checkpointPaths = checkpointPrefix
            ? {
                segments: `${checkpointPrefix}/segments.json`,
                draftSegments: `${checkpointPrefix}/draft_segments.json`,
                draft: `${checkpointPrefix}/draft.txt`,
                reconciliation: `${checkpointPrefix}/translation_reconciliation.json`,
                layout: `${checkpointPrefix}/translation_layout.json`,
            }
            : {
                segments: "segments.json",
                draftSegments: "draft_segments.json",
                draft: "draft.txt",
                reconciliation: "translation_reconciliation.json",
                layout: "translation_layout.json",
            };
        let resumeDraftSegments: Record<string, any> = {};
        try {
            const rawCheckpoint = globalVFS.read(checkpointPaths.draftSegments);
            if (rawCheckpoint) resumeDraftSegments = JSON.parse(rawCheckpoint);
        } catch {
            resumeDraftSegments = {};
        }
        const resumedQaStatus = String((resumeDraftSegments as any)?.__qaStatus?.status || "");
        const resumedSegmentsRaw = globalVFS.read(checkpointPaths.segments);
        const resumedDraft = globalVFS.read(checkpointPaths.draft) || "";
        const resumedLayout = checkpointPaths.layout
            ? globalVFS.read(checkpointPaths.layout)
            : undefined;
        if (["complete", "review_required"].includes(resumedQaStatus) && resumedSegmentsRaw && resumedDraft.trim()) {
            const resumedSegments = JSON.parse(resumedSegmentsRaw) as any[];
            globalVFS.write("segments.json", resumedSegmentsRaw);
            globalVFS.write("draft_segments.json", JSON.stringify(resumeDraftSegments, null, 2));
            globalVFS.write("draft.txt", resumedDraft);
            if (resumedLayout) globalVFS.write("translation_layout.json", resumedLayout);
            bus?.emit_vfs("segments.json", resumedSegmentsRaw);
            bus?.emit_vfs("draft_segments.json", JSON.stringify(resumeDraftSegments, null, 2));
            bus?.emit_vfs("draft.txt", resumedDraft);
            if (resumedLayout) bus?.emit_vfs("translation_layout.json", resumedLayout);
            bus?.emit_draft_snapshot(resumedDraft);
            return {
                status: "translated",
                artifact: "draft.txt",
                segmentCount: resumedSegments.length,
                segments: resumedSegments,
                draftSegments: resumeDraftSegments,
                draft: resumedDraft,
                pipeline: "segmented_translation_resumed_after_qa",
            };
        }

        const result = await runSegmentedTranslation(source, __threadId, {
            scopeInstruction: typeof args.__currentUserQuery === "string" ? args.__currentUserQuery : undefined,
            glossary: Array.isArray(args.__translationTerminology) ? args.__translationTerminology : [],
            targetLanguage: targetLanguage,
            stylePreferences: typeof args.__translationStylePreferences === "string" ? args.__translationStylePreferences : "",
            resumeDraftSegments,
            sourceExtractionAudits: Array.isArray(args.__translationSourceExtractionAudits)
                ? args.__translationSourceExtractionAudits
                : [],
            checkpointPaths,
            layoutDocument: args.__translationSourceLayout as TranslationLayoutDocument | undefined,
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
        globalVFS.write("translation_reconciliation.json", JSON.stringify(result.reconciliation, null, 2));
        if (result.layoutDocument) {
            globalVFS.write("translation_layout.json", JSON.stringify(result.layoutDocument, null, 2));
        }
        bus?.emit_vfs("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        bus?.emit_vfs("draft.txt", result.draft);
        bus?.emit_vfs("translation_reconciliation.json", JSON.stringify(result.reconciliation, null, 2));
        if (result.layoutDocument) {
            bus?.emit_vfs("translation_layout.json", JSON.stringify(result.layoutDocument, null, 2));
        }
        if (checkpointPrefix) {
            globalVFS.write(checkpointPaths.draftSegments, JSON.stringify(result.draftSegments, null, 2));
            globalVFS.write(checkpointPaths.draft, result.draft);
            globalVFS.write(checkpointPaths.reconciliation, JSON.stringify(result.reconciliation, null, 2));
            bus?.emit_vfs(checkpointPaths.draftSegments, JSON.stringify(result.draftSegments, null, 2));
            bus?.emit_vfs(checkpointPaths.draft, result.draft);
            bus?.emit_vfs(checkpointPaths.reconciliation, JSON.stringify(result.reconciliation, null, 2));
            if (result.layoutDocument && checkpointPaths.layout) {
                globalVFS.write(checkpointPaths.layout, JSON.stringify(result.layoutDocument, null, 2));
                bus?.emit_vfs(checkpointPaths.layout, JSON.stringify(result.layoutDocument, null, 2));
            }
        }

        const meta: TranslationSegmentMeta[] = result.segments.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type,
            source: s.source,
            pageNumber: s.pageNumber,
            headingLevel: s.headingLevel,
            listKind: s.listKind,
            tableRowIndex: s.tableRowIndex,
            layoutBlockId: s.layoutBlockId,
            layoutKind: s.layoutKind,
            box2d: s.box2d,
            rotation: s.rotation,
            layoutStyle: s.layoutStyle,
        }));
        globalVFS.write("segments.json", JSON.stringify(meta, null, 2));
        bus?.emit_vfs("segments.json", JSON.stringify(meta, null, 2));
        if (checkpointPrefix) {
            globalVFS.write(checkpointPaths.segments, JSON.stringify(meta, null, 2));
            bus?.emit_vfs(checkpointPaths.segments, JSON.stringify(meta, null, 2));
        }

        bus?.emit_draft_snapshot(result.draft);

        return {
            status: "translated",
            artifact: "draft.txt",
            segmentCount: result.segments.length,
            reconciliation: result.reconciliation,
            draft: result.draft,
            pipeline: "segmented_translation",
        };
    }
};
