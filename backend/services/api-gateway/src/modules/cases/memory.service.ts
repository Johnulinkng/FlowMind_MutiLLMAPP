import { Injectable } from "@nestjs/common";
import { AgentClientService } from "../agent/agent.service";
import { CasesService } from "./cases.service";

@Injectable()
export class MemoryService {
    constructor(
        private readonly agentClientService: AgentClientService,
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

            const conversation = msgs.map(m => {
                const cleanedContent = m.content
                    .replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, "")
                    .replace(/\n\n__DRAFT_READY__[\s\S]*/m, "")
                    .trim();
                return `[${m.role.toUpperCase()}]: ${cleanedContent}`;
            }).join("\n\n");
            const existingPrefs = await this.casesService.getUserPreferences(lawyerId);
            const content = await this.agentClientService.extractUserPreferences(lawyerId, conversation, existingPrefs?.preferences ?? "");

            if (content) {
                await this.casesService.updateUserPreferences(lawyerId, content);
                console.log(`[MemoryService] Updated preferences for lawyer ${lawyerId}`);
            }

        } catch (err) {
            console.error(`[MemoryService] Failed to extract preferences:`, err);
        }
    }
}
