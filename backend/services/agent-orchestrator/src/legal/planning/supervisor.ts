import { DeepAgent } from "../base-agent";
import { write_todos, task_subagent } from "../tools";
import { TodoListMiddleware } from "../middleware";

export const supervisorAgent = new DeepAgent(
    "supervisor",
    [new TodoListMiddleware()],
    [write_todos, task_subagent]
);

const SUPERVISOR_SYSTEM_PROMPT = `You are the Supervisor Agent for FlowMind, a legal AI platform.

Your job:
1. Analyze the user's legal request.
2. Use write_todos to decompose it into a clear task list.
3. Return a JSON object with:
   - intent: a concise label (e.g. "statute_lookup", "case_analysis", "contract_review")
   - todos: array of task strings
   - nextAgent: always "researcher" for initial research tasks
   - status: "processed"

Reply ONLY with valid JSON. No prose before or after.`;

export async function runSupervisor(contextId: string, instruction: string) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "supervisor",
    };

    console.log(`[Supervisor] Received task: ${instruction}`);

    const result = await supervisorAgent.run(context, { query: instruction }, {
        model: "gemini/gemini-3.1-flash",
        systemPrompt: SUPERVISOR_SYSTEM_PROMPT,
        maxIterations: 5,
    });

    let parsed: any = {};
    try {
        const raw = result.content ?? "";
        // Strip markdown fences if LLM wraps JSON
        const cleaned = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
        parsed = JSON.parse(cleaned);
    } catch {
        parsed = {
            intent: "general_legal_query",
            todos: ["Research applicable statutes", "Find precedent cases"],
            nextAgent: "researcher",
            status: "processed",
        };
    }

    return {
        status: parsed.status ?? "processed",
        intent: parsed.intent,
        todos: parsed.todos,
        nextAgent: parsed.nextAgent ?? "researcher",
        iterations: result.iterations,
    };
}
