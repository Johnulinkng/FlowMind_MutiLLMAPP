import { Tool } from "./index";
import { getBus } from "../stream/agent-bus";
import { globalVFS } from "../middleware/filesystem";
import { runSegmentedTranslation } from "../tasks/segmented-translation";

export const translate_document: Tool = {
    name: "translate_document",
    description: "用户要求翻译文件时必须首选使用此工具。该工具会执行完整的分段翻译流水线并自动写入 draft.txt。",
    execute: async (args) => {
        const { __threadId } = args;
        const bus = __threadId ? getBus(__threadId) : undefined;

        // Signal the frontend to open the translation canvas
        bus?.emit_canvas_intent("translation");

        const source = globalVFS.read("source.txt") ?? "";
        if (!source || source.trim().length === 0) {
            bus?.emit_translation_failed("source.txt is empty", []);
            return { error: "source.txt is empty. Cannot start segmented translation pipeline." };
        }

        if (!__threadId) {
            return { error: "threadId is required for streaming segmented translation." };
        }

        const result = await runSegmentedTranslation(source, __threadId);
        globalVFS.write("draft_segments.json", JSON.stringify(result.draftSegments, null, 2));
        globalVFS.write("draft.txt", result.draft);

        return {
            status: "translated",
            artifact: "draft.txt",
            segmentCount: result.segments.length,
            pipeline: "segmented_translation",
        };
    }
};
