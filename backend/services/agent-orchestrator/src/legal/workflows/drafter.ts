import { DeepAgent } from "../base-agent";
import { read_file, write_file, execute_sandbox, list_files } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";
import { globalVFS } from "../middleware/filesystem";
import { buildDrafterPrompt, type PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";

export const draftingAgent = new DeepAgent(
    "drafter",
    [new FilesystemMiddleware()],
    [read_file, write_file, list_files, execute_sandbox]
);

export async function runDrafter(contextId: string, promptContext?: PromptContext) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "drafter",
    };

    console.log(`[Drafter] Reading VFS and drafting legal output...`);

    const result = await draftingAgent.run(context, { action: "draft_document" }, {
        model: resolveModelByRole("drafting"),
        systemPrompt: buildDrafterPrompt(promptContext),
        maxIterations: 6,
    });

    // Read the final draft from VFS for the caller to use
    const draftContent = globalVFS.read("draft.txt") ?? result.content ?? "";

    return {
        status: "success",
        artifact: "draft.txt",
        content: draftContent,
        iterations: result.iterations,
    };
}
