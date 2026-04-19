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
import { uploadToGemini, deleteGeminiFile } from "../cases/gemini-file";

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

        // ---------------------------------------------------------------
        // Dual-track document resolution:
        //   Real-time track: Upload file to Gemini File API → model reads
        //     the file natively via fileData reference (no text extraction).
        //   Plain text (.txt/.md): inject inline as before.
        //   Images: base64 data URIs for vision.
        // ---------------------------------------------------------------
        let expandedQuery = query.trim();
        const docRegex = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;
        let match;
        const imageBase64Uris: string[] = [];
        const geminiFileRefs: { uri: string; name: string; mimeType: string; displayName: string }[] = [];
        const textDocBlocks: string[] = [];
        const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
        const PLAIN_TEXT_EXTS = new Set(['.txt', '.md']);
        // Track the first resolved docId for canvas metadata persistence
        let resolvedDocId: string | null = null;

        while ((match = docRegex.exec(query.trim())) !== null) {
            const docId = match[2];
            if (!docId) continue;
            try {
                const doc = await this.documentsService.getDocumentRecord(docId);
                if (!resolvedDocId) resolvedDocId = docId;
                
                const extMatch = doc.filename.match(/\.([a-z0-9]+)$/i);
                const ext = (extMatch && extMatch[1]) ? extMatch[1].toLowerCase() : "";

                if (IMAGE_EXTS.has(ext) || ext === 'pdf' || ext === 'docx') {
                    console.log(`[LegalStream] Processing ${doc.filename} natively via Gemini File API caching...`);
                    const { uri, mimeType } = await this.documentsService.getFreshFileUri(docId);
                    geminiFileRefs.push({ uri, name: docId, mimeType, displayName: doc.filename });
                } else {
                    console.log(`[LegalStream] Processing ${doc.filename} via text fallback...`);
                    const { text } = await this.documentsService.getDocumentInfo(docId);
                    if (text && text.trim().length > 0) {
                        textDocBlocks.push(`[附件文档: ${doc.filename}]\n${text.trim().substring(0, 400000)}`);
                    }
                }
            } catch (e: any) {
                console.error(`[LegalStream] Failed to process doc ${docId}:`, e.message);
                textDocBlocks.push(`[附件文档 ${docId}: 处理失败 — ${e.message}]`);
            }
        }

        // Strip storage:// URI block from query — content is now inline above
        expandedQuery = expandedQuery.replace(/\n\n\[Attached documents\]:[\s\S]*/m, '').trim();

        if (textDocBlocks.length > 0) {
            expandedQuery += `\n\n${textDocBlocks.join('\n\n')}`;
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
        let finalDraftBuffer = "";
        let generatedDraft = false;

        const write = (event: { type: string; data: any }) => {
            try {
                if (event.type === "reply_chunk" && event.data?.text) {
                    finalReplyBuffer += event.data.text;
                } else if (event.type === "vfs_update") {
                    generatedDraft = true;
                    if (event.data.path === "draft.txt" && event.data.content) {
                        finalDraftBuffer = event.data.content;
                    }
                } else if (event.type === "content_chunk") {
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

            const promptContext: Record<string, any> = {
                conversationHistory,
                userPreferences: prefs?.preferences,
                customTerminology: formattedTerms,
                fileUris: imageBase64Uris,   // vision images
                orgId: user.orgId,
            };

            // Pass Gemini File API references for real-time inference
            if (geminiFileRefs.length > 0) {
                promptContext.geminiFileRefs = geminiFileRefs;
            }

            await this.agentClientService.streamLegalRequest(threadId, expandedQuery, promptContext, bus);

            // Persist the agent's finalized answer back into MongoDB
            if (finalReplyBuffer.trim()) {
                await this.casesService.saveMessage(currentSessionId, "assistant", finalReplyBuffer.trim());
            } else if (generatedDraft) {
                // Save the draft tag along with the literal drafted content so historical canvases can read it back
                // Infer canvas intent from the original user query
                const queryLower = query.trim().toLowerCase();
                const canvasIntent = (queryLower.includes("翻译") || queryLower.includes("translate") || queryLower.includes("双语"))
                    ? "translation"
                    : "document_drafting";
                // Embed metadata markers so historical canvas restoration is deterministic
                const metaLines = resolvedDocId
                    ? `__DOC_ID__:${resolvedDocId}\n__INTENT__:${canvasIntent}\n`
                    : `__INTENT__:${canvasIntent}\n`;
                const storedMsg = finalDraftBuffer.trim()
                    ? `__DRAFT_READY__\n${metaLines}\n${finalDraftBuffer.trim()}`
                    : `__DRAFT_READY__\n${metaLines}`;
                await this.casesService.saveMessage(currentSessionId, "assistant", storedMsg);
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

            // Cleanup Gemini File API uploads in background (fire-and-forget)
            for (const ref of geminiFileRefs) {
                deleteGeminiFile(ref.name).catch(() => { });
            }
        }
    }
}
