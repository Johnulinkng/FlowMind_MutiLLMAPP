import { Injectable } from "@nestjs/common";
import { GatewayService } from "../chat/gateway.service";
import { CasesService } from "./cases.service";

@Injectable()
export class MemoryService {
    constructor(
        private readonly gatewayService: GatewayService,
        private readonly casesService: CasesService
    ) { }

    /**
     * Run this async in the background after a session completes
     * to extract long-term user preferences from the chat history.
     */
    async extractUserPreferences(lawyerId: string, sessionId: string) {
        try {
            const msgs = await this.casesService.getMessages(sessionId);
            if (msgs.length < 2) return; // Not enough data to extract habits

            const conversation = msgs.map(m => `[${m.role.toUpperCase()}]: ${m.content}`).join("\n\n");
            const existingPrefs = await this.casesService.getUserPreferences(lawyerId);

            const prompt = `You are a legal assistant memory analyzer.
Your job is to read the latest conversation between a lawyer (User) and the AI (Assistant).
Extract any implicit or explicit preferences, drafting habits, or stylistic choices the lawyer expects.
Combine these new insights with their EXISTING preferences (if any) and output a concise, updated bulleted list.

EXISTING PREFERENCES:
${existingPrefs?.preferences ?? "None"}

LATEST CONVERSATION:
${conversation}

Output ONLY the final bulleted list of preferences. If no preferences can be inferred, output the EXISTING PREFERENCES exactly as they were.`;

            // We borrow the chat completion logic from GatewayService just to talk to LiteLLM
            const response = await this.gatewayService.dispatchChat(
                { id: lawyerId, displayName: "System Memory Extractor" },
                {
                    model: "gemini/gemini-3.1-flash",
                    prompt
                }
            );

            if (response?.text) {
                await this.casesService.updateUserPreferences(lawyerId, response.text);
                console.log(`[MemoryService] Updated preferences for lawyer ${lawyerId}`);
            }

        } catch (err) {
            console.error(`[MemoryService] Failed to extract preferences:`, err);
        }
    }
}
