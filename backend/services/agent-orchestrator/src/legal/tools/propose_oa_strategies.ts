import type { Tool } from "./index";
import { getBus } from "../stream/agent-bus";

function cleanText(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

export const propose_oa_strategies: Tool = {
    name: "propose_oa_strategies",
    description: "Proposes interactive OA reply strategies (like pure argument, amendment, etc.) to the user. Call this tool when you have analyzed the Office Action and want the user to click one of the strategy buttons.",
    execute: async (args: Record<string, any>) => {
        const question = cleanText(args.question) || "请选择本次 OA 答复策略。";
        const options = (Array.isArray(args.options) ? args.options : [])
            .map((opt: any, index: number) => ({
                id: cleanText(opt?.id) || `option_${index + 1}`,
                label: cleanText(opt?.label) || cleanText(opt?.id) || `方案 ${index + 1}`,
                description: cleanText(opt?.description),
                risk: cleanText(opt?.risk),
                prompt: cleanText(opt?.prompt) || cleanText(opt?.description)
            }))
            .filter((opt: any) => opt.label && opt.prompt);
        const threadId = args.__threadId;

        if (!threadId) {
            return { error: "threadId is required" };
        }

        const bus = getBus(threadId);
        if (!bus) {
            return { error: `No AgentBus found for thread ${threadId}` };
        }

        if (options.length === 0) {
            return { error: "At least one OA strategy option with label and prompt is required." };
        }

        const payload = {
            question,
            options
        };

        const markdown = `\n\n\`\`\`json:oa_options\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`;
        bus.emit_oa_options(payload);
        bus.emit_reply_chunk(markdown);

        return {
            status: "options_proposed",
            optionsCount: options.length,
            message: "OA strategy cards successfully emitted to user."
        };
    }
};
