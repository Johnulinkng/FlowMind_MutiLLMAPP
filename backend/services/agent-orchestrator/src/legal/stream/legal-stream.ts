import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { buildUnifiedAgentPrompt } from "../prompts";
import type { PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";

// Tools
import { search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art } from "../tools";
import { TodoListMiddleware, FilesystemMiddleware } from "../middleware";

let didLogModelRouting = false;

export async function runLegalStream(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    globalVFS.clear(threadId);
    globalVFS.attachThread(threadId);

    try {
        await globalVFS.runWithThread(threadId, async () => {
            const allTools = [search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art];
            const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];

            const agent = new DeepAgent("assistant", middlewares, allTools);
            if (!didLogModelRouting) {
                didLogModelRouting = true;
                console.log(
                    `[runLegalStream] model routing unified=${resolveModelByRole("unified")} supervisor=${resolveModelByRole("supervisor")} drafting=${resolveModelByRole("drafting")} research=${resolveModelByRole("research")} review=${resolveModelByRole("review")}`
                );
            }

            const prompt = buildUnifiedAgentPrompt(promptContext);

            // Build multimodal content if image references exist. Gemini File API
            // documents travel through promptContext so the native Gemini client can
            // attach fileData parts without serializing them as text.
            let finalQuery: any = userQuery;
            const contentParts: any[] = [{ type: "text", text: userQuery }];

            // Vision images (base64 data URIs)
            if (promptContext?.fileUris && promptContext.fileUris.length > 0) {
                contentParts.push(...promptContext.fileUris.map(uri => ({
                    type: "image_url",
                    image_url: { url: uri }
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
        });

    } catch (err: any) {
        console.error(`[runLegalStream] ERROR for thread=${threadId}:`, err.message ?? err);
        console.error(`[runLegalStream] Stack:`, err.stack ?? "no stack");
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
