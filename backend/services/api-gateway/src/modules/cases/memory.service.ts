import { Injectable } from "@nestjs/common";
import { AgentClientService } from "../agent/agent.service";
import { CasesService } from "./cases.service";

function cleanMessageContent(content: string, maxDraftChars = 1000): string {
    const marker = "__DRAFT_READY__";
    const markerIndex = content.indexOf(marker);
    if (markerIndex < 0) {
        return content.replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, "").trim();
    }

    const before = content.slice(0, markerIndex).trim();
    const cleanBefore = before.replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, "").trim();

    const lines = content.slice(markerIndex).split(/\r?\n/);
    let metaLinesCount = 1; // including __DRAFT_READY__ itself
    for (const line of lines.slice(1)) {
        if (line.startsWith("__DOC_ID__:") || line.startsWith("__INTENT__:") || line.startsWith("__VFS_FILES__:") || line.startsWith("__VFS_REF__:")) {
            metaLinesCount++;
        } else {
            break;
        }
    }

    const remaining = lines.slice(metaLinesCount).join("\n").trim();
    if (remaining.length > 0) {
        const truncated = remaining.length > maxDraftChars 
            ? remaining.substring(0, maxDraftChars) + "\n... (内容过长已截断) ..." 
            : remaining;
        return `${cleanBefore}\n\n[生成内容预览]:\n${truncated}`.trim();
    }

    return cleanBefore;
}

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
                return `[${m.role.toUpperCase()}]: ${cleanMessageContent(m.content)}`;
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
