import { DeepAgent } from "../base-agent";
import { write_file } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";

// Mock tools for research
const search_laws = {
    name: "search_laws",
    description: "Search laws collection.",
    execute: async (args: any) => ({ hits: ["Civil Code Article 1000"] })
};

const search_cases = {
    name: "search_cases",
    description: "Search case precedents.",
    execute: async (args: any) => ({ hits: ["Case 2023-XY-123"] })
};

const search_patents = {
    name: "search_patents",
    description: "Search patent match.",
    execute: async (args: any) => ({ hits: [] })
};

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
