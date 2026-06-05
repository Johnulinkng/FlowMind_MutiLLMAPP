import { Tool } from "./index";
import { getBus } from "../stream/agent-bus";

export const propose_oa_strategies: Tool = {
    name: "propose_oa_strategies",
    description: "Proposes interactive OA reply strategies (like pure argument, amendment, etc.) to the user. Call this tool when you have analyzed the Office Action and want the user to click one of the strategy buttons.",
    execute: async (args: Record<string, any>) => {
        const question = args.question || "请选择您的答复策略：";
        const options = Array.isArray(args.options) ? args.options : [];
        const threadId = args.__threadId;

        if (!threadId) {
            return { error: "threadId is required" };
        }

        const bus = getBus(threadId);
        if (!bus) {
            return { error: `No AgentBus found for thread ${threadId}` };
        }

        const payload = {
            question,
            options: options.map((opt: any) => ({
                id: opt.id || "",
                label: opt.label || "",
                description: opt.description || "",
                risk: opt.risk || "",
                prompt: opt.prompt || ""
            }))
        };

        const markdown = `\n\n\`\`\`json:oa_options\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`;
        bus.emit("reply_chunk", { text: markdown });

        return {
            status: "options_proposed",
            optionsCount: options.length,
            message: "OA strategy cards successfully emitted to user."
        };
    }
};
