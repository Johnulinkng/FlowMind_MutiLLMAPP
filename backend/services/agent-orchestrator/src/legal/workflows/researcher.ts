import { DeepAgent } from "../base-agent";
import { write_file, search_laws, search_cases, search_patents, list_files } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";

export const researchAgent = new DeepAgent(
    "researcher",
    [new FilesystemMiddleware()],
    [search_laws, search_cases, search_patents, write_file, list_files]
);

const RESEARCHER_SYSTEM_PROMPT = `You are the Research Agent for FlowMind, a legal AI platform.

Your job:
1. Read the task and intent from the input.
2. Autonomously decide which search tools to call: search_laws, search_cases, search_patents.
3. After gathering results, use write_file to save a structured summary to "facts.txt" in this format:
   - Statutes Found: [law names with article numbers]
   - Precedent Cases: [case names and holdings]
   - Key Facts: [bullet summary for the drafter]
4. Reply with a JSON object: { "status": "success", "files_written": ["facts.txt"] }

Use the search tools actively. Write your findings to facts.txt. Do not hallucinate citations.`;

export async function runResearcher(contextId: string, task: string, intent: string = "") {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "researcher",
    };

    console.log(`[Researcher] Investigating: ${task}`);

    const result = await researchAgent.run(context, { task, intent }, {
        model: "gemini/gemini-3.1-flash",
        systemPrompt: RESEARCHER_SYSTEM_PROMPT,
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
