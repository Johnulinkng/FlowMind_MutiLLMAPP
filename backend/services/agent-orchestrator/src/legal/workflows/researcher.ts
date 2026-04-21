import { DeepAgent } from "../base-agent";
import { write_file, search_laws, search_cases, search_patents, list_files } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";
import { buildResearcherPrompt, type PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";

export const researchAgent = new DeepAgent(
    "researcher",
    [new FilesystemMiddleware()],
    [search_laws, search_cases, search_patents, write_file, list_files]
);

export async function runResearcher(contextId: string, task: string, intent: string = "", promptContext?: PromptContext) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "researcher",
    };

    console.log(`[Researcher] Investigating: ${task}`);

    const result = await researchAgent.run(context, { task, intent }, {
       model: resolveModelByRole("research"),
        systemPrompt: buildResearcherPrompt(promptContext),
        maxIterations: 8,
    });

    let parsed: any = {};
    try {
        const raw = result.content ?? "";
        const cleaned = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
        parsed = JSON.parse(cleaned);
    } catch {
        parsed = { status: "success", files_written: ["facts.txt"] };
    }

    return {
        status: parsed.status ?? "success",
        files_written: parsed.files_written ?? [],
        iterations: result.iterations,
    };
}
