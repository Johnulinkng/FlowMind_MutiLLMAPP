import { DeepAgent } from "../base-agent";
import { write_todos, task_subagent } from "../tools";
import { TodoListMiddleware } from "../middleware";
import { buildSupervisorPrompt, type PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";

export const supervisorAgent = new DeepAgent(
    "supervisor",
    [new TodoListMiddleware()],
    [write_todos, task_subagent]
);

export async function runSupervisor(contextId: string, instruction: string, promptContext?: PromptContext) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "supervisor",
    };

    console.log(`[Supervisor] Received task: ${instruction}`);

    const result = await supervisorAgent.run(context, { query: instruction }, {
        model: resolveModelByRole("supervisor"),
        systemPrompt: buildSupervisorPrompt(promptContext),
        maxIterations: 5,
    });

    let parsed: any = {};
    try {
        const raw = result.content ?? "";
        // Extract JSON block even if LLM includes conversational text
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        const cleaned = jsonMatch ? jsonMatch[0] : raw;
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
        needs_canvas: parsed.needs_canvas ?? false,
        todos: parsed.todos,
        nextAgent: parsed.nextAgent ?? "researcher",
        directReply: parsed.directReply ?? null,
        iterations: result.iterations,
    };
}
