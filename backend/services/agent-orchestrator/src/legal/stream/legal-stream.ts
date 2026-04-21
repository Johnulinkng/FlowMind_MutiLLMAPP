import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { buildUnifiedAgentPrompt } from "../prompts";
import type { PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";

// Tools
import { search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document, fetch_prior_art } from "../tools";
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

        const allTools = [search_laws, search_cases, search_patents, write_file, read_file, write_todos, translate_document, fetch_prior_art];
        const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];

        const agent = new DeepAgent("assistant", middlewares, allTools);

        const prompt = buildUnifiedAgentPrompt(promptContext);

        // Build multimodal content if file references exist
        let finalQuery: any = userQuery;
        const contentParts: any[] = [{ type: "text", text: userQuery }];

        // Vision images (base64 data URIs)
        if (promptContext?.fileUris && promptContext.fileUris.length > 0) {
            contentParts.push(...promptContext.fileUris.map(uri => ({
                type: "image_url",
                image_url: { url: uri }
            })));
        }

        // Gemini File API references (PDF/DOCX uploaded to Gemini)
        // LiteLLM translates image_url with Gemini file URI → Gemini fileData part
        if (promptContext?.geminiFileRefs && promptContext.geminiFileRefs.length > 0) {
            contentParts.push(...promptContext.geminiFileRefs.map(ref => ({
                type: "image_url",
                image_url: { url: ref.uri }
            })));
        }

        if (contentParts.length > 1) {
            finalQuery = contentParts;
        }

        await agent.run(
            { threadId, workspaceId: "default", agentId: "assistant", orgId: promptContext?.orgId },
            finalQuery,
            {
                model: resolveModelByRole("unified"),
                systemPrompt: prompt,
                promptContext,
                maxIterations: 15
            }
        );

    } catch (err: any) {
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
