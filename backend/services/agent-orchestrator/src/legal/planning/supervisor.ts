import { DeepAgent } from "../base-agent";
import { write_todos, task_subagent } from "../tools";
import { TodoListMiddleware } from "../middleware";
import { buildSupervisorPrompt, type PromptContext } from "../prompts";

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
        model: "gpt-5.4",
        systemPrompt: buildSupervisorPrompt(promptContext),
        maxIterations: 5,
    });

    let parsed: any = {};
    try {
        const raw = result.content ?? "";
        // Extract just the JSON block
        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
            parsed = JSON.parse(match[0]);
        } else {
            throw new Error("No JSON found");
        }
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
        directReply: parsed.directReply ?? null,
        iterations: result.iterations,
    };
}
