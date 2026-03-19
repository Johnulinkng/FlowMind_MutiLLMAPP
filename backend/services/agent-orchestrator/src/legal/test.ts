import { runSupervisor } from "./planning/supervisor";
import { runResearcher } from "./workflows/researcher";
import { runDrafter } from "./workflows/drafter";

async function main() {
    const contextId = "test-thread-1";
    console.log("=== Starting DeepAgent Workflow ===");

    const p1 = await runSupervisor(contextId, "帮我查一下离婚相关的法条");
    console.log("Supervisor Output:", p1);

    if (p1.nextAgent === "researcher") {
        const p2 = await runResearcher(contextId, p1.intent!);
        console.log("Researcher Output:", p2);

        if (p2.status === "success") {
            const p3 = await runDrafter(contextId);
            console.log("Drafter Output:", p3);
        }
    }

    console.log("=== DeepAgent Workflow Completed ===");
}

main().catch(console.error);
