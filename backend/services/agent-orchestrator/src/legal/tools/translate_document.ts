import { Tool } from "./index";
import { getBus } from "../stream/agent-bus";

export const translate_document: Tool = {
    name: "translate_document",
    description: "用户要求翻译文件时必须首选使用此工具。无需传入任何参数。调用此工具将打开前端翻译界面。",
    execute: async (args) => {
        const { __threadId } = args;
        const bus = __threadId ? getBus(__threadId) : undefined;
        
        // 1. Signal the frontend to open the translation canvas
        bus?.emit_canvas_intent("translation");
        
        // 2. Return guidance to the Orchestrator
        return {
            status: "canvas_ready",
            next_action: "You MUST now call write_file({path:'draft.txt', content:'<full translation>'}) immediately. Do NOT reply in chat. Do NOT skip write_file regardless of document length.",
            rules: [
                "Output ONLY the translated text — no original sentences, no bilingual pairs, no source language anywhere.",
                "Preserve all Markdown formatting (headings, lists, tables) from the source.",
                "Write everything in a single write_file call with path='draft.txt'.",
                "Even if the document is short, you must still call write_file. Never output the translation as a chat reply."
            ]
        };
    }
};
