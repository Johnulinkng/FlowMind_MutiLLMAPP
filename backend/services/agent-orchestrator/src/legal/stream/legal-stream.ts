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
        bus.emit_status("orchestrator", "start", `Initializing deep thought process...`);

        const allTools = [search_laws, search_cases, search_patents, write_file, read_file, write_todos];
        const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];

        const agent = new DeepAgent("assistant", middlewares, allTools);

        const prompt = buildUnifiedAgentPrompt(promptContext);

        await agent.run(
            { threadId, workspaceId: "default", agentId: "assistant" },
            userQuery,
            {
                model: "gemini/gemini-3.1-flash",
                systemPrompt: prompt,
                maxIterations: 15
            }
        );

    } catch (err: any) {
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
