import { DeepAgent } from "../base-agent";
import { write_file, search_laws, search_cases, search_patents } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";

export const researchAgent = new DeepAgent(
    "researcher",
    [new FilesystemMiddleware()],
    [search_laws, search_cases, search_patents, write_file]
);

export async function runResearcher(contextId: string, task: string) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "researcher",
    };

    console.log(`[Researcher] Investigating: ${task}`);
    const result = await researchAgent.run(context, { task });

    // Writes to Virtual FS
    console.log(`[Researcher] Writing facts to VFS...`);
    return { status: "success", facts_written: true };
}
