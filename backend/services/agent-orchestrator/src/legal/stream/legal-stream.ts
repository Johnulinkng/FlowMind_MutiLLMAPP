import { getBus } from "./agent-bus";
import { runSupervisor } from "../planning/supervisor";
import { runResearcher } from "../workflows/researcher";
import { runDrafter } from "../workflows/drafter";
import { chatCompletion } from "../llm/client";
import { globalVFS } from "../middleware/filesystem";
import { buildCasualChatPrompt } from "../prompts";
import type { PromptContext } from "../prompts";

/**
 * Orchestrates Supervisor -> Researcher -> Drafter for legal queries.
 * For casual chat, takes a fast path directly to LLM without artifacts.
 *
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
        // --- Supervisor: intent classification ---
        bus.emit_status("supervisor", "start", `Analyzing: ${userQuery}`);
        const supervisorResult = await runSupervisor(threadId, userQuery, promptContext);
        bus.emit_status("supervisor", "done", `Intent: ${supervisorResult.intent}`);

        // --- Fast path: casual chat ---
        if (supervisorResult.nextAgent === "none" || supervisorResult.intent === "casual_chat") {
            bus.emit_status("assistant", "start", "Composing reply...");

            // Use the direct reply from supervisor if available, otherwise call LLM
            let replyText = supervisorResult.directReply ?? "";

            if (!replyText) {
                const response = await chatCompletion(
                    "gemini/gemini-3.1-flash",
                    [
                        { role: "system", content: buildCasualChatPrompt() },
                        { role: "user", content: userQuery },
                        ...(promptContext?.conversationHistory ? [
                            { role: "system" as const, content: `Previous conversation:\n${promptContext.conversationHistory}` }
                        ] : [])
                    ]
                );
                replyText = response.choices[0]?.message.content ?? "I'm here to help with your legal questions.";
            }

            // Stream the reply in chunks
            const chunkSize = 60;
            for (let i = 0; i < replyText.length; i += chunkSize) {
                bus.emit_reply_chunk(replyText.slice(i, i + chunkSize));
            }

            bus.emit_status("assistant", "done", "Reply complete");
        } else {
            // --- Full legal research pipeline ---

            // --- Researcher ---
            bus.emit_status("researcher", "start", "Searching law databases & precedents...");
            const researcherResult = await runResearcher(
                threadId,
                supervisorResult.todos?.join("; ") ?? userQuery,
                supervisorResult.intent,
                promptContext
            );
            bus.emit_status("researcher", "done", `Research complete`);

            // Emit VFS update for the facts file so frontend sources panel populates
            const factsContent = globalVFS.read("facts.txt") ?? "";
            if (factsContent) {
                bus.emit_vfs("facts.txt", factsContent);
            }

            // --- Drafter ---
            bus.emit_status("drafter", "start", "Drafting formal legal analysis...");
            const drafterResult = await runDrafter(threadId, promptContext);
            bus.emit_status("drafter", "done", `Document complete`);

            // Stream draft as typewriter chunks
            const draftContent = drafterResult.content ?? "";
            const chunkSize = 80;
            for (let i = 0; i < draftContent.length; i += chunkSize) {
                bus.emit_chunk(draftContent.slice(i, i + chunkSize));
            }
        }
    } catch (err: any) {
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
