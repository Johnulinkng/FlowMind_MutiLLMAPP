import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { buildUnifiedAgentPrompt } from "../prompts";
import type { PromptContext } from "../prompts";

// Tools
import { search_laws, search_cases, search_patents, write_file, read_file, write_todos } from "../tools";
import { TodoListMiddleware, FilesystemMiddleware } from "../middleware";

export async function runLegalStream(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    globalVFS.attachThread(threadId);

    try {
        bus.emit_status("supervisor", "start", `Analyzing intent...`);

        const allTools = [search_laws, search_cases, search_patents, write_file, read_file, write_todos];
        const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];

        const agent = new DeepAgent("assistant", middlewares, allTools);

        const prompt = buildUnifiedAgentPrompt(promptContext);

        let finalQuery: any = userQuery;
        if (promptContext?.fileUris && promptContext.fileUris.length > 0) {
            finalQuery = [
                { type: "text", text: userQuery },
                ...promptContext.fileUris.map(uri => ({
                    type: "image_url",
                    image_url: { url: uri }
                }))
            ];
        }

        await agent.run(
            { threadId, workspaceId: "default", agentId: "assistant" },
            finalQuery,
            {
                model: "gemini/gemini-3.1-pro-preview",
                systemPrompt: prompt,
                maxIterations: 15
            }
        );

    } catch (err: any) {
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
