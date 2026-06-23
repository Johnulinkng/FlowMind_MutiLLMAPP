import type { FastifyReply, FastifyRequest } from "fastify";
import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as path from "node:path";

import { AuthService } from "../auth/auth.service";
import { CasesService } from "../cases/cases.service";
import { MemoryService } from "../cases/memory.service";
import { TermsService } from "../terminology/terms.service";
import { createBus, destroyBus, getBus } from "../../stream/agent-bus";
import { AgentClientService } from "../agent/agent.service";
import { DocumentsService } from "../cases/documents.service";
import { StoreService } from "../storage/store.service";
import { deleteGeminiFile, uploadToGemini } from "../cases/gemini-file";
import type { ParseMode } from "../cases/parse-mode";
import { ARTIFACT_VFS_PATHS, isCanvasPersistedVfsPath } from "./canvas-vfs-paths";
import {
    decideAttachmentContextDecision,
    type GeminiUploadState,
    isWordDocumentExtension
} from "./attachment-context-decision";
const MAX_INLINE_DOCUMENT_CHARS = 400_000;
const MAX_FILES_PER_REQUEST = 8;
const MAX_TOTAL_DOCUMENT_CHARS = 300_000;
const MAX_SESSION_TITLE_CHARS = 60;
const PARSE_MODE_STRATEGY_VERSION = "ziwen-intent-hard-fail-v2";
let didLogParseModeStrategy = false;

type GeminiFileRef = { uri: string; name: string; mimeType: string; displayName: string };
type LegalStreamIntent = "translation" | "patent_oa_strategy" | "patent_oa_draft" | "other";

function normalizeLegalStreamIntent(value: unknown, isTranslation: boolean): LegalStreamIntent {
    if (isTranslation) return "translation";
    const normalized = String(value || "").trim();
    if (normalized === "patent_oa_strategy" || normalized === "patent_oa_draft") return normalized;
    return "other";
}

function shouldInlineExtractedDocument(isTranslationIntent: boolean, text: string): boolean {
    return !isTranslationIntent && text.trim().length > 0;
}

function throwExactTranslationExtractionError(filename: string, err: any): never {
    const reason = err?.message || String(err || "unknown error");
    const error = new Error(`Translation source exact parsing failed for ${filename}: ${reason}`) as Error & { code?: string };
    error.code = "TRANSLATION_SOURCE_PARSE_FAILED";
    throw error;
}

function encodeCanvasFiles(files: Record<string, string>) {
    return Buffer.from(JSON.stringify(files), "utf8").toString("base64");
}

function isOaDraftingCanvasIntent(intent: string | null | undefined): boolean {
    const normalized = String(intent || "").trim().toLowerCase();
    return normalized === "oa_drafting" || normalized === "oa" || normalized.includes("office action");
}

function hasUsableOaDraft(vfsFiles: Record<string, string>): boolean {
    if ((vfsFiles["opinion_response.txt"] || "").trim()) return true;
    if ((vfsFiles["claims_amendment.txt"] || "").trim()) return true;

    const rawArtifacts = vfsFiles["canvas_artifacts.json"];
    if (!rawArtifacts) return false;
    try {
        const parsed = JSON.parse(rawArtifacts);
        const artifacts = Array.isArray(parsed?.artifacts) ? parsed.artifacts : [];
        return artifacts.some((artifact: any) => {
            const content = String(artifact?.content || "").trim();
            const status = String(artifact?.status || "").trim().toLowerCase();
            const kind = String(artifact?.kind || "").trim().toLowerCase();
            if (!content || status === "streaming" || status === "pending") return false;
            return kind.includes("oa_opinion") || kind.includes("opinion") || kind.includes("claim");
        });
    } catch {
        return false;
    }
}

function isFollowUpQuery(previousVfsFiles?: Record<string, string>, query?: string): boolean {
    const hasDraft = Boolean(
        previousVfsFiles?.["opinion_response.txt"] ||
        previousVfsFiles?.["draft.txt"]
    );
    if (!hasDraft) return false;

    // Check for explicit restart signals
    const lowerQuery = String(query || "").toLowerCase().trim();
    const restartSignals = ["重新生成", "全部重写", "重新起草", "重新写", "重写"];
    const isRestart = restartSignals.some(signal => lowerQuery.includes(signal));
    
    return !isRestart;
}

function buildFallbackSessionTitle(query: string): string {
    const cleaned = query
        .trim()
        .replace(/^(请|帮我|帮|你好|您好|麻烦|可以|能否|能|请问|我想|我要|我需要|我想要|我希望)\s*/u, "")
        .replace(/[？?。！!，,、\n\r]+.*/s, "")
        .replace(/\s+/g, " ")
        .trim();
    const fallback = cleaned || "新对话";
    return Array.from(fallback).slice(0, 20).join("").trim() || "新对话";
}

function sanitizeSessionTitle(rawTitle: string, fallbackTitle: string): string {
    const cleaned = rawTitle
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/[<>]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned) return fallbackTitle;
    const bounded = Array.from(cleaned).slice(0, MAX_SESSION_TITLE_CHARS).join("").trim();
    return bounded || fallbackTitle;
}

function extractStorageDocIds(text: string): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const regex = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        const docId = match[2];
        if (!docId || seen.has(docId)) continue;
        seen.add(docId);
        ids.push(docId);
    }
    return ids;
}

function stripAttachmentReferencesForIntent(text: string): string {
    return text
        .replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, "")
        .trim();
}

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
        if (line.startsWith("__DOC_ID__:") || line.startsWith("__INTENT__:") || line.startsWith("__VFS_FILES__:")) {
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

@Controller("api/v1/legal")
export class LegalStreamController {
    private activeStreams = new Map<string, {
        promise: Promise<void>;
        bus: any;
    }>();
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly memoryService: MemoryService,
        private readonly termsService: TermsService,
        private readonly agentClientService: AgentClientService,
        private readonly storeService: StoreService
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

        let threadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;
        const startMs = Date.now();

        const normalizedQuery = query.trim();
        let currentSessionId = sessionId;
        if (currentSessionId) {
            try {
                const session = await this.casesService.getSession(currentSessionId, user.id);
                if (session?.threadId) {
                    threadId = session.threadId;
                }
            } catch (err) {
                // Ignore and use generated threadId
            }
        }
        let isNewSession = false;
        let fallbackSessionTitle = "新对话";

        // ---------------------------------------------------------------
        // CRITICAL: Flush SSE 200 + headers IMMEDIATELY — before any
        // async work (MongoDB, intent classification, doc processing).
        // Without this, the browser's fetch() blocks waiting for HTTP 200
        // and may time out or get killed by proxies.
        // ---------------------------------------------------------------
        reply.raw.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Thread-Id": threadId,
            ...(currentSessionId ? { "X-Session-Id": currentSessionId } : {}),
        });
        reply.raw.flushHeaders?.();

        // Check if there is already an active stream for this thread
        const active = this.activeStreams.get(threadId);
        if (active) {
            console.log(`[LegalStream] Re-attaching client to existing stream for thread=${threadId}`);
            const { bus, promise } = active;

            const writeReattached = (event: any) => {
                try {
                    reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
                } catch {
                    // Client disconnected
                }
            };

            // Flush cached events immediately
            for (const cachedEvent of bus.eventCache || []) {
                writeReattached(cachedEvent);
            }

            const onEvent = (event: any) => {
                writeReattached(event);
            };
            bus.on("event", onEvent);

            const localHeartbeat = setInterval(() => {
                try {
                    reply.raw.write(`data: ${JSON.stringify({ type: "heartbeat", data: {} })}\n\n`);
                } catch {
                    // Client gone
                }
            }, 8000);

            try {
                await promise;
            } finally {
                clearInterval(localHeartbeat);
                bus.off("event", onEvent);
                if (bus.listenerCount("event") === 0) {
                    destroyBus(threadId);
                }
                reply.raw.end();
            }
            return;
        }

        const bus = createBus(threadId);

        const write = (event: { type: string; data: any }) => {
            bus.emit("event", event);
        };

        // Set up write function
        let finalReplyBuffer = "";
        let finalDraftBuffer = "";
        let finalCanvasIntent: string | null = null;
        const finalVfsFiles: Record<string, string> = {};
        let generatedDraft = false;

        const writeToRawReply = (event: { type: string; data: any }) => {
            try {
                if (event.type === "reply_chunk" && event.data?.text) {
                    finalReplyBuffer += event.data.text;
                } else if (event.type === "canvas_intent" && event.data?.intent) {
                    finalCanvasIntent = String(event.data.intent).trim().toLowerCase();
                } else if (event.type === "vfs_update") {
                    const path = String(event.data?.path || "");
                    const content = typeof event.data?.content === "string" ? event.data.content : "";
                    if (path && isCanvasPersistedVfsPath(path)) {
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

        // Send an immediate connected event so client/proxy see real SSE data
        write({ type: "connected", data: { threadId, ts: Date.now() } });

        const isOaSelectedOption = normalizedQuery.includes("oa_selected_option");
        if (isOaSelectedOption) {
            write({ type: "canvas_intent", data: { intent: "oa_drafting" } });
        }

        try {
            // Auto-create case and session if missing, so chat can proceed simply
            if (!currentSessionId) {
                isNewSession = true;
                const rawTitle = buildFallbackSessionTitle(normalizedQuery);
                const caseTitle = rawTitle || "新案件";
                const targetCaseId = caseId ?? (await this.casesService.createCase(user.orgId, user.id, caseTitle)).id;
                fallbackSessionTitle = rawTitle || "新对话";
                currentSessionId = (await this.casesService.createSession(targetCaseId, user.id, fallbackSessionTitle, threadId)).id;
            }

            // Always save user's current query
            await this.casesService.saveMessage(currentSessionId, "user", normalizedQuery);

            if (isNewSession && currentSessionId) {
                const sessionIdForTitle = currentSessionId;
                void this.agentClientService
                    .generateSessionTitle(normalizedQuery)
                    .then((result) => sanitizeSessionTitle(result?.title || "", fallbackSessionTitle))
                    .then((title) => this.casesService.updateSessionTitle(sessionIdForTitle, user.id, title))
                    .catch((err: any) => {
                        console.warn(
                            `[LegalStream] Async session title generation failed for ${sessionIdForTitle}: ${err?.message || err}`
                        );
                    });
            }
        } catch (err: any) {
            write({ type: "agent_status", data: { agent: "system", status: "error", code: "SESSION_INIT_FAILED", message: err.message, ts: Date.now() } });
            write({ type: "done", data: {} });
            reply.raw.end();
            return;
        }

        // Emit the session creation early as a stream fallback in case reverse proxies strip custom headers
        if (!sessionId && currentSessionId) {
            write({ type: "session_created", data: { sessionId: currentSessionId } });
        }

        let expandedQuery = normalizedQuery;
        let parseMode: ParseMode = "default";
        let classifiedIntent: LegalStreamIntent = "other";
        let isTranslationIntent = false;
        let translationTargetLanguage: string | null = null;
        let translationSourceScope: "attached_files" | "inline_text" | "none" = "none";
        const docRegex = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;
        let match;
        const imageBase64Uris: string[] = [];
        const geminiFileRefs: GeminiFileRef[] = [];
        const textDocBlocks: string[] = [];
        const attachmentDocIds: string[] = [];
        const translationSourceParseModeByDocId: Record<string, ParseMode> = {};

        // Track the first resolved docId for canvas metadata persistence
        let resolvedDocId: string | null = null;

        let rawMsgs: any[] = [];
        let shouldEmitStages = false;
        try {
            if (currentSessionId) {
                rawMsgs = await this.casesService.getMessages(currentSessionId);
            }
            const currentAttachmentCount = extractStorageDocIds(normalizedQuery).length;
            const hasHistoryFiles = rawMsgs.some((m, idx) => {
                if (idx === rawMsgs.length - 1) return false;
                return /storage:\/\/([^\s/]+)\/([\.\w:-]+)/.test(m.content);
            });
            const queryKeywordsComplex = () => {
                const lower = normalizedQuery.toLowerCase();
                const keywords = [
                    "合同", "协议", "审查", "答复", "起草", "撰写", "修改", "生成", "分析", 
                    "检索", "查询", "对比文件", "新颖性", "创造性", "防卷", "先行词", 
                    "法律", "法规", "条例", "指南", "陈述书", "评估", "总结"
                ];
                return keywords.some(kw => lower.includes(kw));
            };
            if (currentAttachmentCount > 0 || hasHistoryFiles || queryKeywordsComplex()) {
                shouldEmitStages = true;
            }
        } catch (err) {
            console.warn(`[LegalStream] Failed to pre-determine complexity: ${err}`);
        }

        // Create and subscribe to the bus BEFORE runLegalStream so events are captured
        let lastRunningProcessingStage: string | null = null;
        let didEmitReplyGenerationStage = false;
        const emitProcessingStage = (stage: string, status: "running" | "done" | "error", extra?: { done?: number; total?: number }) => {
            if (!shouldEmitStages) return;
            if (status === "running") lastRunningProcessingStage = stage;
            write({ type: "processing_stage", data: { stage, status, ...extra, ts: Date.now() } });
        };

        const onEvent = (event: any) => {

            if (event.type === "tool_execution") {
                const toolName = event.data?.tool_name;
                const toolStatus = event.data?.status;
                if (shouldEmitStages) {
                    if (toolName === "translate_document") {
                        if (toolStatus === "running") emitProcessingStage("translation", "running");
                        if (toolStatus === "success") emitProcessingStage("translation", "done");
                        if (toolStatus === "error") emitProcessingStage("translation", "error");
                    } else if (toolName === "draft_oa_reply" || toolName === "propose_oa_strategies") {
                        if (toolStatus === "running") emitProcessingStage("oa_planning", "running");
                        if (toolStatus === "success") emitProcessingStage("oa_planning", "done");
                        if (toolStatus === "error") emitProcessingStage("oa_planning", "error");
                    }
                }
            } else if (event.type === "reply_chunk") {
                if (shouldEmitStages && !didEmitReplyGenerationStage) {
                    didEmitReplyGenerationStage = true;
                    emitProcessingStage("reply_generation", "running");
                }
            } else if (event.type === "done") {
                if (shouldEmitStages) {
                    if (didEmitReplyGenerationStage) {
                        emitProcessingStage("reply_generation", "done");
                    } else if (lastRunningProcessingStage) {
                        emitProcessingStage(lastRunningProcessingStage, "done");
                    }
                }
            }
            writeToRawReply(event);
        };
        bus.on("event", onEvent);

        // Start heartbeat IMMEDIATELY using data: format (not SSE comment)
        // so that proxies and browsers treat it as real traffic.
        let sseHeartbeat: ReturnType<typeof setInterval> | undefined = setInterval(() => {
            try { reply.raw.write(`data: ${JSON.stringify({ type: "heartbeat", data: {} })}\n\n`); } catch { /* client gone */ }
        }, 8_000);

        const runPromise = (async () => {
            try {
            if (!didLogParseModeStrategy) {
                didLogParseModeStrategy = true;
                console.log(
                    `[LegalStream] parse mode strategy=${PARSE_MODE_STRATEGY_VERSION}, stream=GET-only`
                );
            }

            let classifierAttachmentDocIds: string[] = [];

            // Extract previousVfsFiles early to determine if this is a follow-up query
            let previousVfsFiles: Record<string, string> = {};
            for (let i = rawMsgs.length - 1; i >= 0; i--) {
                const msg = rawMsgs[i];
                if (msg.role === "assistant" && msg?.content?.includes("__VFS_FILES__:")) {
                    const lines = msg.content.split(/\r?\n/);
                    for (const line of lines) {
                        if (line.startsWith("__VFS_FILES__:")) {
                            const encodedVfs = line.slice("__VFS_FILES__:".length).trim();
                            try {
                                const decoded = JSON.parse(Buffer.from(encodedVfs, "base64").toString("utf8"));
                                if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                                    previousVfsFiles = decoded;
                                }
                            } catch (e) {
                                console.warn("[LegalStream] Failed to decode previous VFS files", e);
                            }
                            break;
                        }
                    }
                    if (Object.keys(previousVfsFiles).length > 0) {
                        break;
                    }
                }
            }

            const isFollowUp = isFollowUpQuery(previousVfsFiles, normalizedQuery);

            try {
                if (shouldEmitStages) {
                    emitProcessingStage("intent_classifying", "running");
                }
                const currentClassifierAttachmentDocIds = extractStorageDocIds(normalizedQuery);
                classifierAttachmentDocIds = currentClassifierAttachmentDocIds;
                const classifierUsesHistoricalAttachments = classifierAttachmentDocIds.length === 0 && rawMsgs.length > 0;
                if (classifierUsesHistoricalAttachments) {
                    const lastIdx = rawMsgs.length - 1;
                    const startIdx = (rawMsgs[lastIdx]?.content === normalizedQuery) ? lastIdx - 1 : lastIdx;
                    for (let i = startIdx; i >= 0; i--) {
                        const historicalIds = extractStorageDocIds(rawMsgs[i]?.content || "");
                        if (historicalIds.length > 0) {
                            classifierAttachmentDocIds = historicalIds;
                            break;
                        }
                    }
                }
                let classifierQuery = normalizedQuery;
                if (classifierAttachmentDocIds.length > 0) {
                    const attachmentNames: string[] = [];
                    for (const docId of classifierAttachmentDocIds) {
                        try {
                            const record = await this.documentsService.getDocumentRecord(docId);
                            attachmentNames.push(record.filename || docId);
                        } catch {
                            attachmentNames.push(docId);
                        }
                    }
                    const cleanRequest = stripAttachmentReferencesForIntent(normalizedQuery) || normalizedQuery;
                    classifierQuery = [
                        "Latest user request:",
                        cleanRequest,
                        "",
                        classifierUsesHistoricalAttachments
                            ? `Previously available documents (${classifierAttachmentDocIds.length}):`
                            : `Current attached documents (${classifierAttachmentDocIds.length}):`,
                        attachmentNames.map((name, index) => `${index + 1}. ${name}`).join("\n")
                    ].join("\n");
                }
                const intent = await this.agentClientService.classifyLegalIntent(classifierQuery);
                isTranslationIntent = Boolean(intent?.isTranslation || intent?.intent === "translation");
                classifiedIntent = normalizeLegalStreamIntent(intent?.intent, isTranslationIntent);

                if (isFollowUp && !isTranslationIntent) {
                    classifiedIntent = "patent_oa_draft";
                    console.log(`[LegalStream] Override intent to patent_oa_draft due to isFollowUp=true`);
                }

                translationTargetLanguage = intent?.targetLanguage || null;
                translationSourceScope = intent?.sourceScope === "attached_files" || intent?.sourceScope === "inline_text"
                    ? intent.sourceScope
                    : "none";
                if (isTranslationIntent && !shouldEmitStages) {
                    shouldEmitStages = true;
                    write({ type: "processing_stage", data: { stage: "intent_classifying", status: "running", ts: Date.now() - 500 } });
                }
                if (shouldEmitStages) {
                    emitProcessingStage("intent_classifying", "done");
                }
                if (classifiedIntent === "patent_oa_draft" && classifierAttachmentDocIds.length > 0) {
                    write({ type: "canvas_intent", data: { intent: "oa_drafting" } });
                }
            } catch (err: any) {
                const code =
                    err?.code ||
                    err?.error?.code ||
                    err?.response?.code ||
                    "INTENT_CLASSIFICATION_FAILED";
                const message =
                    err?.message ||
                    err?.error?.message ||
                    "Intent classification failed";
                write({
                    type: "intent_classification_failed",
                    data: { code: "INTENT_CLASSIFICATION_FAILED", detailCode: code, message }
                });
                emitProcessingStage("intent_classifying", "error");
                write({
                    type: "agent_status",
                    data: {
                        agent: "system",
                        status: "error",
                        code: "INTENT_CLASSIFICATION_FAILED",
                        message,
                        ts: Date.now()
                    }
                });
                write({ type: "done", data: {} });
                return;
            }
            parseMode = isTranslationIntent ? "exact" : "default";

            // Emit parse mode decision so frontend can deterministically know the chat path.
            write({
                type: "document_parse_mode",
                data: {
                    parseMode,
                    intent: classifiedIntent,
                    sourceScope: translationSourceScope,
                    sourceParseModeByDocId: translationSourceParseModeByDocId
                }
            });

            while ((match = docRegex.exec(query.trim())) !== null) {
                const docId = match[2];
                if (!docId) continue;
                if (!attachmentDocIds.includes(docId)) {
                    attachmentDocIds.push(docId);
                }
            }

            if (
                attachmentDocIds.length === 0 &&
                classifierAttachmentDocIds.length > 0 &&
                (
                    (isTranslationIntent && translationSourceScope === "attached_files") ||
                    classifiedIntent === "patent_oa_strategy" ||
                    classifiedIntent === "patent_oa_draft"
                )
            ) {
                for (const docId of classifierAttachmentDocIds) {
                    if (!attachmentDocIds.includes(docId)) {
                        attachmentDocIds.push(docId);
                    }
                }
            }

            // Guard: limit file count per request
            if (attachmentDocIds.length > MAX_FILES_PER_REQUEST) {
                write({
                    type: "reply_chunk",
                    data: { text: `⚠️ 单次最多支持 ${MAX_FILES_PER_REQUEST} 个文件，当前附件数量为 ${attachmentDocIds.length}。请减少文件后重试。` }
                });
                write({ type: "done", data: {} });
                return;
            }

            if (attachmentDocIds.length > 0) {
                emitProcessingStage("file_parsing", "running", { done: 0, total: attachmentDocIds.length });
            }
            let parsedAttachmentCount = 0;
            for (const docId of attachmentDocIds) {
                const docRecord = await this.documentsService.getDocumentRecord(docId);
                const extension = path.extname(docRecord.filename).toLowerCase();
                const isWordDocument = isWordDocumentExtension(extension);

                if (!resolvedDocId) resolvedDocId = docId;

                if (isWordDocument) {
                    let sourceParseMode: ParseMode = isTranslationIntent ? "exact" : parseMode;
                    translationSourceParseModeByDocId[docId] = sourceParseMode;
                    let filename = docRecord.filename;
                    let text = "";

                    try {
                        const result = await this.documentsService.ensureDocumentText(docId, {
                            parseMode: sourceParseMode,
                            maxWaitMs: 1_800_000,
                            pollMs: 1_000,
                            cancelOnTimeout: isTranslationIntent
                        });
                        filename = result.filename;
                        text = result.text;
                    } catch (err: any) {
                        if (!isTranslationIntent) {
                            console.warn(
                                `[LegalStream] Non-translation Word attachment text extraction failed for ${docRecord.filename}; continuing with other attachments: ${err?.message || err}`
                            );
                            textDocBlocks.push(`[附件文档: ${filename}]\n(该附件文本解析失败，已继续基于其它可解析附件处理：${err?.message || err})`);
                        } else {
                            if (sourceParseMode !== "exact") throw err;
                            console.warn(
                                `[LegalStream] Exact Word translation extraction failed for ${docRecord.filename}; blocking translation: ${err?.message || err}`
                            );
                            throwExactTranslationExtractionError(docRecord.filename, err);
                        }
                    }

                    if (shouldInlineExtractedDocument(isTranslationIntent, text)) {
                        textDocBlocks.push(`[附件文档: ${filename}]\n${text.trim().substring(0, MAX_INLINE_DOCUMENT_CHARS)}`);
                    }
                } else {
                    let uploadState: GeminiUploadState = "skipped";
                    let uploadedGeminiFileRef: { uri: string; name: string; mimeType: string; displayName: string } | null = null;

                    if (!isTranslationIntent) {
                        try {
                            const uploadResult = await uploadToGemini(docRecord.storagePath, docRecord.filename);
                            uploadState = "succeeded";
                            uploadedGeminiFileRef = {
                                uri: uploadResult.uri,
                                name: uploadResult.name,
                                mimeType: uploadResult.mimeType,
                                displayName: docRecord.filename
                            };
                        } catch (err: any) {
                            uploadState = "failed";
                            console.warn(
                                `[LegalStream] Gemini file upload failed for ${docRecord.filename} (${parseMode}): ${err?.message || err}`
                            );
                        }
                    }

                    const decision = decideAttachmentContextDecision({
                        parseMode,
                        extension,
                        uploadState
                    });

                    if (decision.shouldKeepGeminiFileRef && uploadedGeminiFileRef) {
                        geminiFileRefs.push(uploadedGeminiFileRef);
                    }

                    if (decision.shouldInjectText) {
                        let sourceParseMode: ParseMode = parseMode;
                        if (isTranslationIntent) {
                            translationSourceParseModeByDocId[docId] = sourceParseMode;
                        }
                        let filename = docRecord.filename;
                        let text = "";
                        try {
                            const result = await this.documentsService.ensureDocumentText(docId, {
                                parseMode: sourceParseMode,
                                maxWaitMs: 1_800_000,
                                pollMs: 1_000,
                                cancelOnTimeout: isTranslationIntent
                            });
                            filename = result.filename;
                            text = result.text;
                        } catch (err: any) {
                            if (!isTranslationIntent) {
                                console.warn(
                                    `[LegalStream] Non-translation attachment text extraction failed for ${docRecord.filename}; continuing with other attachments: ${err?.message || err}`
                                );
                                textDocBlocks.push(`[附件文档: ${filename}]\n(该附件文本解析失败，已继续基于其它可解析附件处理：${err?.message || err})`);
                            } else {
                                if (sourceParseMode !== "exact") throw err;
                                console.warn(
                                    `[LegalStream] Exact translation extraction failed for ${docRecord.filename}; blocking translation: ${err?.message || err}`
                                );
                                throwExactTranslationExtractionError(docRecord.filename, err);
                            }
                        }
                        if (shouldInlineExtractedDocument(isTranslationIntent, text)) {
                            textDocBlocks.push(`[附件文档: ${filename}]\n${text.trim().substring(0, MAX_INLINE_DOCUMENT_CHARS)}`);
                        }
                    }
                }
                
                parsedAttachmentCount += 1;
                if (attachmentDocIds.length > 0) {
                    emitProcessingStage("file_parsing", "running", { done: parsedAttachmentCount, total: attachmentDocIds.length });
                }
            }
            if (attachmentDocIds.length > 0) {
                emitProcessingStage("file_parsing", "done", { done: attachmentDocIds.length, total: attachmentDocIds.length });
            }

            emitProcessingStage("business_processing", "running");

            // Strip storage:// URI block from query — content is now inline above
            expandedQuery = expandedQuery.replace(/\n\n\[(?:Attached documents|附加文档)\]:[\s\S]*/m, "").trim();
            // Document blocks are separated from the query and passed independently
            // so base-agent can place them in a dedicated message slot with caching.

            // Build structured history (message array) for multi-message assembly
            // rawMsgs already fetched and prepared above

            // Re-hydrate documents from previous turns: scan history for storage:// URIs
            // that were uploaded in earlier messages. The DB only stores normalizedQuery
            // (with storage:// URIs, not the actual text), so we need to re-fetch.
            const hydratedDocIds = new Set<string>(attachmentDocIds);
            const historicDocIdsToFetch: string[] = [];
            const shouldHydrateHistoricDocs = !isTranslationIntent;
            if (shouldHydrateHistoricDocs) {
                for (const msg of rawMsgs) {
                    const historyDocRegex = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;
                    let m: RegExpExecArray | null;
                    while ((m = historyDocRegex.exec(msg.content)) !== null) {
                        const historicDocId = m[2];
                        if (historicDocId && !hydratedDocIds.has(historicDocId)) {
                            hydratedDocIds.add(historicDocId);
                            historicDocIdsToFetch.push(historicDocId);
                        }
                    }
                }
            }

            // Fetch all historic docs in parallel (they should already be parsed from round 1)
            if (historicDocIdsToFetch.length > 0) {
                write({ type: "agent_status", data: { agent: "system", status: "working", message: `正在加载 ${historicDocIdsToFetch.length} 个历史文档...`, ts: Date.now() } });
                const results = await Promise.allSettled(
                    historicDocIdsToFetch.map(async (docId) => {
                        const docRecord = await this.documentsService.getDocumentRecord(docId);
                        const extension = path.extname(docRecord.filename).toLowerCase();
                        let geminiRef: GeminiFileRef | null = null;

                        if (!isWordDocumentExtension(extension)) {
                            try {
                                const uploaded = await uploadToGemini(docRecord.storagePath, docRecord.filename);
                                geminiRef = {
                                    uri: uploaded.uri,
                                    name: uploaded.name,
                                    mimeType: uploaded.mimeType,
                                    displayName: docRecord.filename
                                };
                            } catch (err: any) {
                                console.warn(
                                    `[LegalStream] Historic Gemini file upload failed for ${docRecord.filename} (${parseMode}): ${err?.message || err}`
                                );
                            }
                        }

                        const textResult = await this.documentsService.ensureDocumentText(docId, {
                            parseMode,
                            maxWaitMs: 2_000,
                            pollMs: 200,
                            cancelOnTimeout: true
                        });

                        return {
                            docId,
                            textResult,
                            geminiRef,
                            filename: textResult.filename,
                            text: textResult.text
                        };
                    })
                );
                let successCount = 0;
                for (const r of results) {
                    if (r.status === "fulfilled") {
                        if (!resolvedDocId) resolvedDocId = r.value.docId;
                        if (r.value.geminiRef) {
                            geminiFileRefs.push(r.value.geminiRef);
                        }
                        if (!r.value.text?.trim()) {
                            continue;
                        }
                        textDocBlocks.push(`[附件文档: ${r.value.filename}]\n${r.value.text.trim().substring(0, MAX_INLINE_DOCUMENT_CHARS)}`);
                        successCount++;
                    } else {
                        console.warn(`[LegalStream] Historic document hydration failed: ${r.reason?.message || r.reason}`);
                    }
                }
                write({ type: "agent_status", data: { agent: "system", status: "working", message: `成功加载 ${successCount} 个历史文档，正在准备回复...`, ts: Date.now() } });
            }

            // Build clean history: strip storage:// URI attachment blocks and drafted contents from messages
            // so they don't pollute the trimmed history (document content lives in <documents> slot)
            // Note: rawMsgs has the current query as its last element (just saved to DB), so we slice(0, -1) to exclude it.
            const structuredHistory = rawMsgs.slice(0, -1).map(m => ({
                role: m.role,
                content: cleanMessageContent(m.content)
            })).filter(m => m.content.length > 0);

            // Memory: Long-Term (Preferences)
            const prefs = await this.casesService.getUserPreferences(user.id);

            // Personal terminology glossary: isolated per user inside the org.
            const terms = await this.termsService.listTerms(user.orgId, user.id);
            const languageOrder = ["zh", "en", "ja", "ko"] as const;
            const normalizeTermMap = (term: any) => ({
                zh: String(term?.terms?.zh ?? term?.zh ?? "").trim(),
                en: String(term?.terms?.en ?? term?.en ?? "").trim(),
                ja: String(term?.terms?.ja ?? term?.ja ?? "").trim(),
                ko: String(term?.terms?.ko ?? term?.ko ?? "").trim(),
            });
            const formattedTerms = terms.length > 0
                ? terms.map(t => {
                    const termMap = normalizeTermMap(t);
                    const pairs = languageOrder
                        .filter(lang => termMap[lang])
                        .map(lang => `${lang}: ${termMap[lang]}`)
                        .join(" | ");
                    const meta = [t.domain, t.source].filter(Boolean).join(", ");
                    return pairs ? `- ${pairs}${meta ? ` (${meta})` : ""}` : "";
                }).filter(Boolean).join("\n")
                : "";

            const promptContext: Record<string, any> = {
                structuredHistory,
                inlineDocumentBlocks: textDocBlocks,
                userPreferences: prefs?.preferences,
                customTerminology: formattedTerms,
                translationTerminology: terms.map(t => {
                    const termMap = normalizeTermMap(t);
                    return {
                        terms: termMap,
                        zh: termMap.zh,
                        en: termMap.en,
                        ja: termMap.ja,
                        ko: termMap.ko,
                        domain: t.domain,
                        source: t.source
                    };
                }),
                fileUris: imageBase64Uris,   // vision images
                attachmentDocIds: isTranslationIntent
                    ? (translationSourceScope === "attached_files" ? attachmentDocIds : [])
                    : Array.from(hydratedDocIds),
                documentParseMode: parseMode,
                translationSourceParseModeByDocId,
                classifiedIntent,
                translationTargetLanguage,
                orgId: user.orgId,
                userId: user.id,
                previousVfsFiles,
                vfsFilesList: Object.keys(previousVfsFiles),
            };

            if (
                !isTranslationIntent &&
                (classifiedIntent === "patent_oa_strategy" || classifiedIntent === "patent_oa_draft") &&
                textDocBlocks.length > 0
            ) {
                promptContext.oaDocumentContextText = textDocBlocks.join("\n\n");
                promptContext.oaDocumentContextSourceCount = textDocBlocks.length;
                promptContext.oaDocumentContextTitles = textDocBlocks
                    .map((block) => String(block || "").match(/^\[([^\]\r\n]{1,200})\]/)?.[1]?.trim())
                    .filter((title): title is string => Boolean(title));
            }

            console.log(
                `[LegalStream] promptContext intent=${classifiedIntent} attachments=${promptContext.attachmentDocIds?.length ?? 0} inlineBlocks=${textDocBlocks.length} inlineChars=${textDocBlocks.reduce((sum, block) => sum + String(block || "").length, 0)}`
            );

            // Pass Gemini File API references for real-time inference
            if (geminiFileRefs.length > 0) {
                promptContext.geminiFileRefs = geminiFileRefs;
            }

            // Document processing done — keep the heartbeat running during LLM execution
            // to prevent Caddy/NAT from dropping the connection during long generation pauses.

            await this.agentClientService.streamLegalRequest(threadId, expandedQuery, promptContext, bus);

            // Persist the agent's finalized answer back into MongoDB
            let finalMsgToSave = finalReplyBuffer.trim();

            if (generatedDraft) {
                const canvasIntent = finalCanvasIntent ?? (isTranslationIntent ? "translation" : "document_drafting");
                const persistedCanvasFiles = Object.fromEntries(
                    Object.entries(finalVfsFiles).filter(([path, content]) =>
                        isCanvasPersistedVfsPath(path) &&
                        typeof content === "string"
                    )
                );
                const shouldPersistDraft =
                    !isOaDraftingCanvasIntent(canvasIntent) ||
                    hasUsableOaDraft(persistedCanvasFiles);
                if (shouldPersistDraft) {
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
                        finalVfsFiles["canvas_artifacts.json"] ||
                        finalDraftBuffer;
                    const draftPart = primaryDraft.trim()
                        ? `\n\n__DRAFT_READY__\n${metaLines}\n${primaryDraft.trim()}`
                        : `\n\n__DRAFT_READY__\n${metaLines}`;

                    finalMsgToSave += draftPart;
                } else {
                    console.warn("[LegalStream] Skipped OA draft marker because no usable OA draft content was produced.");
                }
            }

            if (finalMsgToSave) {
                await this.casesService.saveMessage(currentSessionId, "assistant", finalMsgToSave.trim());
            }

            // Estimate and record usage since agent orchestrator does not emit raw token usage
            const historyChars = structuredHistory.reduce((sum: number, m: any) => sum + (m.content?.length ?? 0), 0);
            const promptChars = (expandedQuery || "").length + historyChars;
            const responseChars = (finalMsgToSave || "").length;
            const promptTokens = Math.ceil(promptChars * 0.75) || 10;
            const completionTokens = Math.ceil(responseChars * 0.75) || 10;
            
            await this.storeService.appendUsage({
                id: `usage_${crypto.randomUUID().replace(/-/g, "")}`,
                userId: user.id,
                userLabel: user.displayName || user.id,
                modelId: "agent-orchestrator",
                provider: "flowmind",
                createdAt: new Date().toISOString(),
                success: true,
                durationMs: Date.now() - startMs,
                useWebSearch: false,
                hasImage: imageBase64Uris.length > 0,
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
                responseCost: (promptTokens + completionTokens) * 0.000005,
                promptPreview: normalizedQuery.slice(0, 160),
                error: ""
            }).catch(() => {});

            // After successful generation, background extract long-term preferences
            this.memoryService.extractUserPreferences(user.id, currentSessionId).catch(() => { });

        } catch (err: any) {
            emitProcessingStage(lastRunningProcessingStage ?? "business_processing", "error");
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
            if (sseHeartbeat) clearInterval(sseHeartbeat);
            bus.off("event", onEvent);
            if (bus.listenerCount("event") === 0) {
                destroyBus(threadId);
            }
            reply.raw.end();

            // Cleanup Gemini File API uploads in background (fire-and-forget)
            for (const ref of geminiFileRefs) {
                deleteGeminiFile(ref.name).catch(() => { });
            }
        }
        })();

        this.activeStreams.set(threadId, { promise: runPromise, bus });
        try {
            await runPromise;
        } finally {
            this.activeStreams.delete(threadId);
        }
    }
}
