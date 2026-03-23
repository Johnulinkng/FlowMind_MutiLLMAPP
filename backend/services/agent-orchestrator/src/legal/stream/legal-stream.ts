import { getBus } from "./agent-bus";
import { runSupervisor } from "../planning/supervisor";
import { runResearcher } from "../workflows/researcher";
import { runDrafter } from "../workflows/drafter";
import { globalVFS } from "../middleware/filesystem";
import type { PromptContext } from "../prompts";

/**
 * Orchestrates Supervisor -> Researcher -> Drafter.
 * Emits all events onto the AgentBus created by the SSE controller before this call.
 * The SSE controller subscribes to the bus before calling this function.
 */
export async function runLegalStream(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    globalVFS.attachThread(threadId);

    try {
        // --- Supervisor ---
        bus.emit_status("supervisor", "start", `Analyzing: ${userQuery}`);
        const supervisorResult = await runSupervisor(threadId, userQuery, promptContext);
        bus.emit_status("supervisor", "done", `Intent: ${supervisorResult.intent}`);

        // --- Researcher ---
        bus.emit_status("researcher", "start", "Searching laws, cases, and patents...");
        const researcherResult = await runResearcher(
            threadId,
            supervisorResult.todos?.join("; ") ?? userQuery,
            supervisorResult.intent,
            promptContext
        );
        bus.emit_status("researcher", "done", `Wrote ${researcherResult.files_written?.join(", ") ?? "facts.txt"}`);

        // --- Drafter ---
        bus.emit_status("drafter", "start", "Drafting formal legal response...");
        const drafterResult = await runDrafter(threadId, promptContext);
        bus.emit_status("drafter", "done", `Produced ${drafterResult.artifact}`);

        // Stream draft as typewriter chunks
        const draftContent = drafterResult.content ?? "";
        const chunkSize = 80;
        for (let i = 0; i < draftContent.length; i += chunkSize) {
            bus.emit_chunk(draftContent.slice(i, i + chunkSize));
        }
    } catch (err: any) {
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
