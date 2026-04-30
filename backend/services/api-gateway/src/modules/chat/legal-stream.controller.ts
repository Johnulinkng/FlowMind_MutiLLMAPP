import type { FastifyReply, FastifyRequest } from "fastify";
import { Controller, Post, Get, Query, Req, Res } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as path from "node:path";

import { AuthService } from "../auth/auth.service";
import { CasesService } from "../cases/cases.service";
import { MemoryService } from "../cases/memory.service";
import { TermsService } from "../terminology/terms.service";
import { createBus, destroyBus } from "../../stream/agent-bus";
import { AgentClientService } from "../agent/agent.service";
import { DocumentsService } from "../cases/documents.service";
import { uploadToGemini, deleteGeminiFile } from "../cases/gemini-file";
import type { ParseMode } from "../cases/parse-mode";

const TRANSLATION_KEYWORDS = ["翻译", "translate", "translation", "双语", "bilingual"];

export function fallbackIsTranslationIntent(query: string): boolean {
    const lower = query.toLowerCase();
    return TRANSLATION_KEYWORDS.some(keyword => lower.includes(keyword.toLowerCase()));
}

const ARTIFACT_VFS_PATHS = new Set(["draft.txt", "opinion_response.txt", "claims_amendment.txt"]);
const CANVAS_PERSISTED_VFS_PATHS = new Set([
    "draft.txt",
    "opinion_response.txt",
    "claims_amendment.txt",
    "source.txt",
    "facts.txt",
    "draft_segments.json"
]);

function encodeCanvasFiles(files: Record<string, string>) {
    return Buffer.from(JSON.stringify(files), "utf8").toString("base64");
}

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

    @Post("stream")
    async stream(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply
    ) {
        const body = request.body as any;
        const query = body?.q;
        const sessionId = body?.sessionId;
        const caseId = body?.caseId;
        const user = await this.authService.requireUser(request);

        if (!query?.trim()) {
            return reply.status(400).send({ error: "Query parameter 'q' is required." });
        }

        const threadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;

        let currentSessionId = sessionId;

        try {
            // Auto-create case and session if missing, so chat can proceed simply
            if (!currentSessionId) {
                // Generate a short, meaningful title from the user's first message
                const rawTitle = query.trim()
                    .replace(/^(请|帮我|帮|你好|您好|麻烦|可以|能否|能|请问|我想|我要|我需要|我想要|我希望)\s*/u, "")
                    .replace(/[？?。！!，,、\n\r]+.*/s, "")
                    .trim()
                    .substring(0, 12);
                const caseTitle = rawTitle || "新案件";
                const targetCaseId = caseId ?? (await this.casesService.createCase(user.orgId, user.id, caseTitle)).id;
                currentSessionId = (await this.casesService.createSession(targetCaseId, user.id, rawTitle || "新对话")).id;
            }

            // Always save user's current query
            await this.casesService.saveMessage(currentSessionId, "user", query.trim());
        } catch (err: any) {
            return reply.status(500).send({ error: "Failed to create session context", details: err.message });
        }

        // ---------------------------------------------------------------
        // Prepare SSE Connection Early
        // Flush headers immediately so the client doesn't time out or wait
        // during long document processing / Gemini uploads.
        // ---------------------------------------------------------------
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
        let finalCanvasIntent: string | null = null;
        const finalVfsFiles: Record<string, string> = {};
        let generatedDraft = false;

        const write = (event: { type: string; data: any }) => {
            try {
                if (event.type === "reply_chunk" && event.data?.text) {
                    finalReplyBuffer += event.data.text;
                } else if (event.type === "canvas_intent" && event.data?.intent) {
                    finalCanvasIntent = String(event.data.intent).trim().toLowerCase();
                } else if (event.type === "vfs_update") {
                    const path = String(event.data?.path || "");
                    const content = typeof event.data?.content === "string" ? event.data.content : "";
                    if (path && CANVAS_PERSISTED_VFS_PATHS.has(path)) {
                        finalVfsFiles[path] = content;
                    }
                    if (ARTIFACT_VFS_PATHS.has(path)) {
                        generatedDraft = true;
                        if (path === "draft.txt" && content) {
                            finalDraftBuffer = content;
                        }
                    }
                } else if (event.type === "content_chunk") {
                    generatedDraft = true;
                    if (event.data?.text) {
                        finalDraftBuffer += event.data.text;
                    }
                } else if (event.type === "draft_snapshot" && typeof event.data?.text === "string") {
                    generatedDraft = true;
                    finalDraftBuffer = event.data.text;
                    finalVfsFiles["draft.txt"] = event.data.text;
                }
                reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
            } catch {
                // Client disconnected
            }
        };

        // Emit the session creation early as a stream fallback in case reverse proxies strip custom headers
        if (!sessionId && currentSessionId) {
            write({ type: "session_created", data: { sessionId: currentSessionId } });
        }

        // ---------------------------------------------------------------
        // Dual-track document resolution:
        //   Real-time track: upload case files to Gemini File API so the model
        //     reads them natively in its long-context/multimodal window.
        //   Async persistence track: extracted text is used for canvas source
        //     display and vector indexing, not as the primary reasoning path.
        // ---------------------------------------------------------------
        let expandedQuery = query.trim();
        let parseMode: ParseMode = "default";
        let isTranslationIntent = false;
        const docRegex = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;
        let match;
        const imageBase64Uris: string[] = [];
        const geminiFileRefs: { uri: string; name: string; mimeType: string; displayName: string }[] = [];
        const textDocBlocks: string[] = [];
        const sourceDocBlocks: string[] = [];
        const PLAIN_TEXT_EXTS = new Set(['.txt', '.md']);
        // Track the first resolved docId for canvas metadata persistence
        let resolvedDocId: string | null = null;

        while ((match = docRegex.exec(query.trim())) !== null) {
            const docId = match[2];
            if (!docId) continue;
            try {
                const doc = await this.documentsService.getDocumentRecord(docId);
                if (!resolvedDocId) resolvedDocId = docId;
                const ext = path.extname(doc.filename).toLowerCase();
                write({ type: "agent_status", data: { agent: "system", status: "processing", message: `正在加载附件: ${doc.filename}...` } });

                let extractedText = "";

                if (PLAIN_TEXT_EXTS.has(ext)) {
                    try {
                        const info = await this.documentsService.getCachedDocumentInfo(docId);
                        extractedText = info.text?.trim() ?? "";
                        if (extractedText) {
                            textDocBlocks.push(`[附件文档: ${doc.filename}]\n${extractedText.substring(0, 400000)}`);
                            if (resolvedDocId) {
                                write({ type: "vfs_update", data: { path: "source.txt", content: extractedText, ts: Date.now() } });
                            }
                        }
                    } catch (textErr: any) {
                        console.warn(`[LegalStream] Source text unavailable for ${docId}:`, textErr.message);
                    }
                    continue;
                }

                let geminiUploadSuccess = false;
                // Only use Gemini Native File API for supported extensions. 
                // .docx/.doc are NOT supported by streamGenerateContent.
                const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);
                
                if (GEMINI_NATIVE_FILE_EXTS.has(ext)) {
                    try {
                        const ref = await uploadToGemini(doc.storagePath, doc.filename);
                        geminiFileRefs.push({ ...ref, displayName: doc.filename });
                        geminiUploadSuccess = true;
                    } catch (uploadErr: any) {
                        console.warn(`[LegalStream] Gemini File API upload failed for ${docId}; falling back to extracted text:`, uploadErr.message);
                    }
                } else {
                    console.log(`[LegalStream] ${ext} is not natively supported by Gemini generateContent; forcing text extraction fallback for ${doc.filename}`);
                }

                if (!geminiUploadSuccess) {
                    try {
                        write({ type: "agent_status", data: { agent: "system", status: "processing", message: `正在进行降级文本提取: ${doc.filename}...` } });
                        // For .docx/.doc, use mammoth for instant extraction if the background worker hasn't finished yet
                        let info = await this.documentsService.getCachedDocumentInfo(docId);
                        extractedText = info.text?.trim() ?? "";
                        
                        if (!extractedText && (ext === '.docx' || ext === '.doc')) {
                             const mammoth = await import("mammoth");
                             const buf = require("fs").readFileSync(doc.storagePath);
                             const result = await mammoth.extractRawText({ buffer: buf });
                             extractedText = result.value;
                        }

                        if (extractedText) {
                            textDocBlocks.push(`[附件文档: ${doc.filename}]\n${extractedText.substring(0, 400000)}`);
                            if (resolvedDocId) {
                                write({ type: "vfs_update", data: { path: "source.txt", content: extractedText, ts: Date.now() } });
                            }
                        }
                    } catch (fallbackErr: any) {
                        console.error(`[LegalStream] Fallback text extraction failed for ${docId}:`, fallbackErr.message);
                        textDocBlocks.push(`[附件文档: ${doc.filename}] (提取失败)`);
                    }
                } else if (resolvedDocId) {
                    // Gemini owns live reasoning; this background text hydration only feeds the canvas reference tab.
                    this.documentsService.getCachedDocumentInfo(docId)
                        .then(info => {
                            if (info.text && info.text.trim()) {
                                write({ type: "vfs_update", data: { path: "source.txt", content: info.text.trim(), ts: Date.now() } });
                            }
                        })
                        .catch(err => console.warn(`[LegalStream] Canvas source hydration unavailable for ${docId}:`, err.message));
                }
            } catch (e: any) {
                console.error(`[LegalStream] Failed to process doc ${docId}:`, e.message);
                textDocBlocks.push(`[附件文档 ${docId}: 处理失败 - ${e.message}]`);
            }
        }

        // Strip storage:// URI blocks after resolving them into native file refs
        // or plain-text fallback blocks.
        expandedQuery = expandedQuery.replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, '').trim();

        if (textDocBlocks.length > 0) {
            expandedQuery += `\n\n${textDocBlocks.join('\n\n')}`;
        }

        // Create and subscribe to the bus BEFORE runLegalStream so events are captured
        const bus = createBus(threadId);
        bus.on("event", write);

        try {
            if (sourceDocBlocks.length > 0) {
                const sourceForCanvas = sourceDocBlocks
                    .map((block) => block.replace(/^\[附件文档:[^\]]*\]\n/, "").trim())
                    .filter(Boolean)
                    .join("\n\n");
                if (sourceForCanvas) {
                    write({ type: "vfs_update", data: { path: "source.txt", content: sourceForCanvas, ts: Date.now() } });
                }
            }

            try {
                const intent = await this.agentClientService.classifyLegalIntent(query.trim());
                isTranslationIntent = Boolean(intent?.isTranslation);
            } catch {
                isTranslationIntent = fallbackIsTranslationIntent(query.trim());
            }
            parseMode = isTranslationIntent ? "exact" : "default";

            // Emit parse mode decision so frontend can deterministically know which pipeline is used.
            write({
                type: "document_parse_mode",
                data: {
                    parseMode,
                    intent: isTranslationIntent ? "translation" : "other"
                }
            });

            while ((match = docRegex.exec(query.trim())) !== null) {
                const docId = match[2];
                if (!docId) continue;
                const { filename, text } = await this.documentsService.ensureDocumentText(docId, {
                    parseMode,
                    maxWaitMs: 300_000,
                    pollMs: 1_000,
                    cancelOnTimeout: true
                });
                if (!resolvedDocId) resolvedDocId = docId;
                if (text && text.trim().length > 0) {
                    textDocBlocks.push(`[附件文档: ${filename}]\n${text.trim().substring(0, 400000)}`);
                }
            }

            // Strip storage:// URI block from query — content is now inline above
            expandedQuery = expandedQuery.replace(/\n\n\[Attached documents\]:[\s\S]*/m, "").trim();
            if (textDocBlocks.length > 0) {
                expandedQuery += `\n\n${textDocBlocks.join("\n\n")}`;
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
            let finalMsgToSave = finalReplyBuffer.trim();

            if (generatedDraft) {
                const queryLower = query.trim().toLowerCase();
                const isOa = queryLower.includes("oa") || queryLower.includes("审查意见") || queryLower.includes("答复策略") || queryLower.includes("office action") || queryLower.includes("权利要求修改");
                const canvasIntent = finalCanvasIntent ?? (isOa
                    ? "oa_drafting"
                    : (queryLower.includes("翻译") || queryLower.includes("translate") || queryLower.includes("双语"))
                        ? "translation"
                        : "document_drafting");
                const persistedCanvasFiles = Object.fromEntries(
                    Object.entries(finalVfsFiles).filter(([path, content]) =>
                        CANVAS_PERSISTED_VFS_PATHS.has(path) &&
                        typeof content === "string" &&
                        !(path === "source.txt" && resolvedDocId && sourceDocBlocks.length <= 1)
                    )
                );
                const filesMeta = Object.keys(persistedCanvasFiles).length > 0
                    ? `__VFS_FILES__:${encodeCanvasFiles(persistedCanvasFiles)}\n`
                    : "";
                const metaLines = resolvedDocId
                    ? `__DOC_ID__:${resolvedDocId}\n__INTENT__:${canvasIntent}\n${filesMeta}`
                    : `__INTENT__:${canvasIntent}\n${filesMeta}`;
                const primaryDraft =
                    finalVfsFiles["draft.txt"] ||
                    finalVfsFiles["opinion_response.txt"] ||
                    finalVfsFiles["claims_amendment.txt"] ||
                    finalDraftBuffer;
                const draftPart = primaryDraft.trim()
                    ? `\n\n__DRAFT_READY__\n${metaLines}\n${primaryDraft.trim()}`
                    : `\n\n__DRAFT_READY__\n${metaLines}`;
                
                finalMsgToSave += draftPart;
            }

            if (finalMsgToSave) {
                await this.casesService.saveMessage(currentSessionId, "assistant", finalMsgToSave.trim());
            }

            // After successful generation, background extract long-term preferences
            this.memoryService.extractUserPreferences(user.id, currentSessionId).catch(() => { });

        } catch (err: any) {
            const responseBody = typeof err?.getResponse === "function" ? err.getResponse() : null;
            const responseMessage =
                typeof responseBody === "string"
                    ? responseBody
                    : responseBody?.message;
            const code =
                (typeof responseBody === "object" && responseBody?.code) ||
                err?.code ||
                "LEGAL_STREAM_ERROR";
            const message = responseMessage || err?.message || "Legal stream failed";

            if (code === "DOCUMENT_PROCESSING_TIMEOUT") {
                write({
                    type: "document_processing_timeout",
                    data: { code, message, waitSeconds: 300, parseMode }
                });
            }

            write({ type: "agent_status", data: { agent: "system", status: "error", code, message, parseMode } });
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
