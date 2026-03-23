/**
 * E2E Integration Test - Full FlowMind Layer 3 Agent Pipeline
 *
 * This test runs the actual Supervisor -> Researcher -> Drafter chain
 * against live LiteLLM endpoints. Requires:
 *   - flowmind-litellm running (or LITELLM_PROXY_BASE_URL set)
 *   - LITELLM_MASTER_KEY set
 *   - GEMINI_API_KEY configured in litellm proxy
 */

import { runSupervisor } from "./planning/supervisor";
import { runResearcher } from "./workflows/researcher";
import { runDrafter } from "./workflows/drafter";
import { globalVFS } from "./middleware/filesystem";

const TEST_QUERY = "买卖合同违约金有没有上限？法院能调整违约金吗？";
const CONTEXT_ID = `e2e-test-${Date.now()}`;

async function main() {
    console.log("\n====================================================");
    console.log(" FlowMind Layer 3 - Full Agent Pipeline E2E Test");
    console.log("====================================================");
    console.log(`Query: ${TEST_QUERY}\n`);

    // --- Step 1: Supervisor ---
    console.log("[Step 1/3] Running Supervisor Agent...");
    const supervisorResult = await runSupervisor(CONTEXT_ID, TEST_QUERY);
    console.log("[Supervisor] Result:", JSON.stringify(supervisorResult, null, 2));

    if (supervisorResult.status !== "processed") {
        throw new Error(`Supervisor failed: ${JSON.stringify(supervisorResult)}`);
    }
    if (!supervisorResult.intent) {
        throw new Error("Supervisor did not produce an intent");
    }
    console.log(`[Supervisor] Intent: ${supervisorResult.intent}, Next: ${supervisorResult.nextAgent}\n`);

    // --- Step 2: Researcher ---
    console.log("[Step 2/3] Running Researcher Agent...");
    const researcherResult = await runResearcher(
        CONTEXT_ID,
        supervisorResult.todos?.join("; ") ?? TEST_QUERY,
        supervisorResult.intent
    );
    console.log("[Researcher] Result:", JSON.stringify(researcherResult, null, 2));

    const factsFile = globalVFS.read("facts.txt");
    console.log(`\n[VFS] facts.txt content:\n${"─".repeat(50)}`);
    console.log(factsFile ?? "(empty - Qdrant collections not yet populated)");
    console.log("─".repeat(50) + "\n");

    // --- Step 3: Drafter ---
    console.log("[Step 3/3] Running Drafting Agent...");
    const drafterResult = await runDrafter(CONTEXT_ID);
    console.log("[Drafter] Result:", JSON.stringify({ status: drafterResult.status, artifact: drafterResult.artifact, iterations: drafterResult.iterations }, null, 2));

    console.log(`\n[VFS] draft.txt content:\n${"═".repeat(50)}`);
    console.log(drafterResult.content || "(empty)");
    console.log("═".repeat(50) + "\n");

    if (!drafterResult.content || drafterResult.content.length < 50) {
        throw new Error("Drafter produced no meaningful output.");
    }

    // --- Summary ---
    console.log("====================================================");
    console.log(" E2E Test PASSED");
    console.log(`  Supervisor iterations:  ${supervisorResult.iterations}`);
    console.log(`  Researcher iterations:  ${researcherResult.iterations}`);
    console.log(`  Drafter iterations:     ${drafterResult.iterations}`);
    console.log(`  VFS files:              ${globalVFS.list().join(", ")}`);
    console.log("====================================================\n");
}

main().catch(err => {
    console.error("\n[E2E FAILED]", err.message);
    process.exit(1);
});
