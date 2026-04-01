import type { FastifyReply, FastifyRequest } from "fastify";
import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import * as crypto from "node:crypto";

import { AuthService } from "../auth/auth.service";
import { CasesService } from "../cases/cases.service";
import { MemoryService } from "../cases/memory.service";
import { TermsService } from "../terminology/terms.service";
import { createBus, destroyBus } from "../../stream/agent-bus";
import { AgentClientService } from "../agent/agent.service";
import { DocumentsService } from "../cases/documents.service";

/**
 * Legal Agent SSE Controller
 *
 * GET /api/v1/legal/stream?q=<user query>
 *
 * Opens a Server-Sent Events stream and runs the full Agent chain:
 *   Supervisor -> Researcher -> Drafter
 *
 * Event types:
 *   agent_status | tool_execution | vfs_update | content_chunk | done
 */
@Controller("api/v1/legal")
export class LegalStreamController {
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly memoryService: MemoryService,
        private readonly termsService: TermsService,
        private readonly agentClientService: AgentClientService
    ) { }

    @Get("stream")
    async stream(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Query("q") query: string,
        @Query("sessionId") sessionId?: string,
        @Query("caseId") caseId?: string
    ) {
        const user = await this.authService.requireUser(request);

        if (!query?.trim()) {
            return reply.status(400).send({ error: "Query parameter 'q' is required." });
        }

        const threadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;

        let currentSessionId = sessionId;

        try {
            // Auto-create case and session if missing, so chat can proceed simply
            if (!currentSessionId) {
                const targetCaseId = caseId ?? (await this.casesService.createCase(user.orgId, user.id, "Auto case")).id;
                currentSessionId = (await this.casesService.createSession(targetCaseId, user.id, query.trim().substring(0, 20))).id;
            }

            // Always save user's current query
            await this.casesService.saveMessage(currentSessionId, "user", query.trim());
        } catch (err: any) {
            return reply.status(500).send({ error: "Failed to create session context", details: err.message });
        }

        // Auto-inject document File URIs to optimize token context instead of massive text
        let expandedQuery = query.trim();
        const docRegex = /storage:\/\/[^\s\/]+\/([\w_:-]+)/g;
        let match;
        const attachedGeminiUris: string[] = [];
        let fallbackTextDocs = "";
        while ((match = docRegex.exec(expandedQuery)) !== null) {
            const docId = match[1];
            if (docId) {
                try {
                    const uri = await this.documentsService.getDocumentGeminiUri(docId);
                    if (uri) {
                        attachedGeminiUris.push(uri);
                    } else {
                        // Fallback text if the file wasn't pushed to Gemini (e.g. legacy text files)
                        const text = await this.documentsService.getDocumentText(docId);
                        fallbackTextDocs += `\n\n--- Attachment Data (${docId}) ---\n${text.substring(0, 10000)}`; 
                    }
                } catch (e: any) {
                    fallbackTextDocs += `\n\n--- Attachment Data (${docId}) ---\n[Error: ${e.message}]`;
                }
            }
        }
        if (fallbackTextDocs) {
            expandedQuery += `\n\n[SYSTEM INSTRUCTION: The user attached legacy text documents:]\n${fallbackTextDocs}`;
        }

        // SSE headers
        reply.raw.setHeader("Content-Type", "text/event-stream");
        reply.raw.setHeader("Cache-Control", "no-cache");
        reply.raw.setHeader("Connection", "keep-alive");
        reply.raw.setHeader("X-Thread-Id", threadId);
        if (currentSessionId) {
            reply.raw.setHeader("X-Session-Id", currentSessionId);
        }
        reply.raw.flushHeaders?.();

        let conversationHistory = "";
        let finalReplyBuffer = "";
        let generatedDraft = false;

        const write = (event: { type: string; data: any }) => {
            try {
                if (event.type === "reply_chunk" && event.data?.text) {
                    finalReplyBuffer += event.data.text;
                } else if (event.type === "vfs_update" || event.type === "content_chunk") {
                    generatedDraft = true;
                }
                reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
            } catch {
                // Client disconnected
            }
        };

        // Create and subscribe to the bus BEFORE runLegalStream so events are captured
        const bus = createBus(threadId);
        bus.on("event", write);

        try {
            // Emit the session creation early as a stream fallback in case reverse proxies strip custom headers
            if (!sessionId && currentSessionId) {
                write({ type: "session_created", data: { sessionId: currentSessionId } });
            }

            // Build history string
            const msgs = await this.casesService.getMessages(currentSessionId);
            conversationHistory = msgs.map(m => `[${m.role.toUpperCase()}]: ${m.content}`).join("\n\n");

            // Memory: Long-Term (Preferences)
            const prefs = await this.casesService.getUserPreferences(user.id);

            // M4 Dictionary: Enforce unified terminology translations
            const terms = await this.termsService.listTerms(user.orgId);
            const formattedTerms = terms.length > 0 
                ? terms.map(t => `- ${t.zh} -> ${t.en}`).join("\n") 
                : "";

            const promptContext = {
                conversationHistory,
                userPreferences: prefs?.preferences,
                customTerminology: formattedTerms,
                fileUris: attachedGeminiUris
            };

            await this.agentClientService.streamLegalRequest(threadId, expandedQuery, promptContext, bus);

            // Persist the agent's finalized answer back into MongoDB
            if (finalReplyBuffer.trim()) {
                await this.casesService.saveMessage(currentSessionId, "assistant", finalReplyBuffer.trim());
            } else if (generatedDraft) {
                await this.casesService.saveMessage(currentSessionId, "assistant", "__DRAFT_READY__");
            }

            // After successful generation, background extract long-term preferences
            this.memoryService.extractUserPreferences(user.id, currentSessionId).catch(() => { });

        } catch (err: any) {
            write({ type: "agent_status", data: { agent: "system", status: "error", message: err.message } });
            write({ type: "done", data: {} });
        } finally {
            bus.removeAllListeners();
            destroyBus(threadId);
            reply.raw.end();
        }
    }
}
