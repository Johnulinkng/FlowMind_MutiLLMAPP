import { DeepAgent } from "../base-agent";
import { write_todos, task_subagent } from "../tools";
import { TodoListMiddleware } from "../middleware";

export const supervisorAgent = new DeepAgent(
    "supervisor",
    [new TodoListMiddleware()],
    [write_todos, task_subagent]
);

export async function runSupervisor(contextId: string, instruction: string) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "supervisor",
    };

    // In a real execution, here we call `legal-supervisor` from LiteLLM via API Gateway.
    // Mock fallback logic since API Gateway has no DB:
    console.log(`[Supervisor] Received task: ${instruction}`);
    const result = await supervisorAgent.run(context, { query: instruction });

    // Example planning step
    console.log(`[Supervisor] Discarding to Researcher Agent...`);
    return { ...result, nextAgent: "researcher", intent: "gather_facts" };
}
