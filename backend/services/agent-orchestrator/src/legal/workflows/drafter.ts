import { DeepAgent } from "../base-agent";
import { read_file, execute_sandbox } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";

export const draftingAgent = new DeepAgent(
    "drafter",
    [new FilesystemMiddleware()],
    [read_file, execute_sandbox]
);

export async function runDrafter(contextId: string) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "drafter",
    };

    console.log(`[Drafter] Drafting output based on VFS facts...`);
    const result = await draftingAgent.run(context, { action: "draft_document" });

    return { status: "success", artifact: "Drafted legal text." };
}
