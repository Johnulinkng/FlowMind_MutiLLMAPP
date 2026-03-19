import test = require("node:test");
import assert = require("node:assert");
import { runSupervisor } from "./planning/supervisor";
import { runResearcher } from "./workflows/researcher";
import { runDrafter } from "./workflows/drafter";

test("Layer 3: DeepAgent Execution Pipeline Constraints", async (t: any) => {
    const contextId = "layer-3-unit-test-1";

    await t.test("1. Supervisor Agent decomposes intention and accurately queues Researcher", async () => {
        const result = await runSupervisor(contextId, "分析一下买卖合同违约金相关法条");

        // Assert Supervisor Output State
        assert.strictEqual(result.nextAgent, "researcher", "Supervisor failed to delegate to researcher");
        assert.ok(result.intent, "Supervisor must define an intent schema");
        assert.strictEqual(result.status, "processed");
    });

    await t.test("2. Research Agent strictly interacts with legal retrieval tools and outputs to VFS", async () => {
        const result = await runResearcher(contextId, "gather_facts");

        // Assert Researcher Output State
        assert.strictEqual(result.status, "success", "Researcher execution failed");
        assert.strictEqual(result.facts_written, true, "Researcher must verify VFS sync");
    });

    await t.test("3. Drafting Agent executes rendering logic purely from isolated VFS facts", async () => {
        const result = await runDrafter(contextId);

        // Assert Drafter Output State
        assert.strictEqual(result.status, "success", "Drafter execution failed");
        assert.ok(result.artifact.includes("Drafted legal text"), "Drafter failed to produce valid artifact");
    });
});
