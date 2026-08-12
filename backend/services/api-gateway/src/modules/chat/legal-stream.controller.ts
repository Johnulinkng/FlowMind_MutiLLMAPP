import type { FastifyReply, FastifyRequest } from "fastify";
import { Body, Controller, Get, OnApplicationBootstrap, OnModuleDestroy, Post, Param, Query, Req, Res } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as path from "node:path";
import { EventEmitter } from "node:events";
import { applyJsonPatch, type JsonPatchOperation, type TranslationSourceExtractionAudit } from "@flowmind/contracts";

import { AuthService } from "../auth/auth.service";
import { CasesService } from "../cases/cases.service";
import { MemoryService } from "../cases/memory.service";
import { TermsService } from "../terminology/terms.service";
import { createBus, destroyBus, getBus } from "../../stream/agent-bus";
import { AgentClientService } from "../agent/agent.service";
import { DocumentsService } from "../cases/documents.service";
import {
    StoreService,
    type StoredMessage,
    type StoredUser,
    type StoredWorkflowTask,
    type StoredWorkflowTaskCheckpoint,
} from "../storage/store.service";
import { WorkflowTaskService } from "../tasks/workflow-task.service";
import { deleteGeminiFile, isGeminiFileUploadAvailable, uploadToGemini } from "../cases/gemini-file";
import type { ParseMode } from "../cases/parse-mode";
import { ARTIFACT_VFS_PATHS, isCanvasPersistedVfsPath } from "./canvas-vfs-paths";
import {
    decideAttachmentContextDecision,
    type GeminiUploadState,
    isWordDocumentExtension
} from "./attachment-context-decision";
import {
    resolveTranslationSourceScope,
    selectAttachmentDocIdsForTranslation,
    uniqueDocIds,
} from "./translation-attachment-scope";
import {
    buildIntentClassifierQuery,
    buildRecentIntentContext,
    cleanIntentHistoryContent,
    limitDocumentContextBlocks,
    normalizeLegalStreamIntent,
    summarizeCanvasWorkspace,
    type IntentDocumentRef,
    type LegalStreamIntent,
    type SessionWorkflowState,
} from "./intent-context";
import {
    buildOaEvidenceIndex,
    shouldBlockOaGeneration,
    type OaDocumentReadFailure,
    type OaIndexedSource,
} from "./oa-document-index";
import { buildTranslationSourceExtractionFailureReport } from "./translation-preflight-reconciliation";
import { estimateVisibleAgentUsage } from "./legal-stream-usage";
import { resolveBusinessParseMode } from "./parse-mode-routing";
const MAX_INLINE_DOCUMENT_CHARS = 400_000;
const MAX_FILES_PER_REQUEST = 32;
const MAX_TOTAL_DOCUMENT_CHARS = 120_000;
const MAX_SESSION_TITLE_CHARS = 60;
const TERMINOLOGY_PREFLIGHT_MAX_SOURCE_CHARS = 48_000;
const PARSE_MODE_STRATEGY_VERSION = "translation-exact-others-fast-v3";
export const TRANSLATION_FRESH_SOURCE_MARKER_PATH = ".runtime/translation-fresh-source-v1.json";
let didLogParseModeStrategy = false;

type GeminiFileRef = { uri: string; name: string; mimeType: string; displayName: string };

const REUSABLE_TRANSLATION_ARTIFACT_PATHS = new Set([
    "source.txt",
    "draft.txt",
    "segments.json",
    "draft_segments.json",
    "translation_manifest.json",
    "translation_report.json",
    "translation_reconciliation.json",
    "translation_layout.json",
    "translation_edits.json",
    "translation_qa_versions.json",
    "translation_review_items.json",
]);

export function discardReusableTranslationArtifacts(
    files: Record<string, string>,
): Record<string, string> {
    return Object.fromEntries(Object.entries(files).filter(([filePath]) => (
        !REUSABLE_TRANSLATION_ARTIFACT_PATHS.has(filePath)
        && !filePath.startsWith("translations/")
    )));
}

function shouldInlineExtractedDocument(isTranslationIntent: boolean, text: string): boolean {
    return !isTranslationIntent && text.trim().length > 0;
}

export function shouldRunTerminologyPreflight(sourceDocumentCount: number, sourceCharacters: number): boolean {
    return sourceDocumentCount <= 1 && sourceCharacters <= TERMINOLOGY_PREFLIGHT_MAX_SOURCE_CHARS;
}

export function shouldPublishWorkflowCompletion(
    executionError: { code: string; message: string } | null,
): boolean {
    return executionError === null;
}

function throwExactTranslationExtractionError(filename: string, err: any): never {
    const reason = err?.message || String(err || "unknown error");
    const error = new Error(`Translation source exact parsing failed for ${filename}: ${reason}`) as Error & {
        code?: string;
        detailCode?: string;
        retryable?: boolean;
        primaryStatus?: number;
        fallbackStatus?: number;
    };
    error.code = "TRANSLATION_SOURCE_PARSE_FAILED";
    error.detailCode = String(err?.code || "DOCUMENT_READ_FAILED");
    error.retryable = err?.retryable !== false;
    if (Number.isFinite(err?.primaryStatus)) error.primaryStatus = Number(err.primaryStatus);
    if (Number.isFinite(err?.fallbackStatus)) error.fallbackStatus = Number(err.fallbackStatus);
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
    const regex = /storage:\/\/([^\s/]+)\/([^\s]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        const docId = match[2];
        if (!docId || seen.has(docId)) continue;
        seen.add(docId);
        ids.push(docId);
    }
    return ids;
}

function cleanMessageContent(content: string): string {
    return cleanIntentHistoryContent(content, 4_000);
}

function readCanvasParagraphContext(query: string): { displayQuery: string; context?: Record<string, unknown> } {
    const marker = "[Canvas paragraph revision context]";
    const markerIndex = query.indexOf(marker);
    if (markerIndex < 0) return { displayQuery: query };
    const beforeMarker = query.slice(0, markerIndex).trim();
    const displayQuery = beforeMarker.startsWith("Latest user request:")
        ? beforeMarker.slice("Latest user request:".length).trim()
        : beforeMarker;
    const payloadStart = markerIndex + marker.length;
    const payloadAndAttachments = query.slice(payloadStart).trimStart();
    const firstLineBreak = payloadAndAttachments.indexOf("\n");
    const payloadLine = (firstLineBreak >= 0 ? payloadAndAttachments.slice(0, firstLineBreak) : payloadAndAttachments).trim();
    const trailingAttachments = firstLineBreak >= 0 ? payloadAndAttachments.slice(firstLineBreak + 1).trim() : "";
    const persistedDisplayQuery = trailingAttachments ? `${displayQuery}\n\n${trailingAttachments}` : displayQuery;
    try {
        const parsed = JSON.parse(payloadLine);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { displayQuery: persistedDisplayQuery };
        return { displayQuery: persistedDisplayQuery, context: parsed as Record<string, unknown> };
    } catch {
        return { displayQuery: persistedDisplayQuery };
    }
}

export function buildTerminalTaskReplayEvents(
    task: StoredWorkflowTask,
    assistantMessage: StoredMessage | null,
    checkpoints: StoredWorkflowTaskCheckpoint[],
): Array<{ type: string; data: any }> {
    const events: Array<{ type: string; data: any }> = [
        { type: "task_snapshot", data: { task } },
    ];
    if (task.caseId && task.sessionId) {
        events.push({
            type: "case_created",
            data: { caseId: task.caseId, sessionId: task.sessionId },
        });
    }

    const canReplayPublishedCompletion = ["success", "degraded", "review_required"].includes(task.status);
    const content = canReplayPublishedCompletion ? String(assistantMessage?.content || "") : "";
    const markerIndex = content.indexOf("__DRAFT_READY__");
    const replyText = (markerIndex >= 0 ? content.slice(0, markerIndex) : content).trim();
    const internalBlock = markerIndex >= 0 ? content.slice(markerIndex) : "";
    const intentLine = internalBlock
        .replaceAll("\r\n", "\n")
        .split("\n")
        .find(line => line.startsWith("__INTENT__:"));
    const canvasIntent = intentLine?.slice("__INTENT__:".length).trim();
    if (canvasIntent) events.push({ type: "canvas_intent", data: { intent: canvasIntent } });

    const checkpointPaths = new Set(checkpoints.map(checkpoint => checkpoint.path));
    for (const checkpoint of checkpoints) {
        if (!isCanvasPersistedVfsPath(checkpoint.path)) continue;
        // Structured translations already contain source text in segments.json
        // and target text in draft_segments.json. Replaying their duplicate flat
        // text files can add megabytes and blocks the browser before Canvas opens.
        const directory = checkpoint.path.includes("/")
            ? checkpoint.path.slice(0, checkpoint.path.lastIndexOf("/") + 1)
            : "";
        if (
            checkpoint.path === `${directory}source.txt`
            && checkpointPaths.has(`${directory}segments.json`)
        ) continue;
        if (
            checkpoint.path === `${directory}draft.txt`
            && checkpointPaths.has(`${directory}draft_segments.json`)
        ) continue;
        events.push({
            type: "vfs_update",
            data: { path: checkpoint.path, content: checkpoint.content },
        });
    }
    if (replyText) events.push({ type: "reply_chunk", data: { text: replyText } });
    if (!replyText && task.status === "failed") {
        events.push({
            type: "agent_status",
            data: {
                agent: "system",
                status: "error",
                code: task.error?.code || "LEGAL_STREAM_ERROR",
                message: task.error?.message || "The task failed before a reply was produced.",
            },
        });
    }
    events.push({ type: "done", data: { taskId: task.id, taskStatus: task.status } });
    return events;
}

export function buildFinalTaskLifecycleEvents(
    task: StoredWorkflowTask,
): Array<{ type: string; data: any }> {
    const events: Array<{ type: string; data: any }> = [
        { type: "task_snapshot", data: { task } },
    ];
    if (task.status === "retryable") {
        events.push({
            type: "task_retrying",
            data: {
                taskId: task.id,
                status: task.status,
                attempt: task.attempt,
                maxAttempts: task.maxAttempts,
                retryAfterMs: 1500,
            },
        });
    }
    events.push({
        type: "done",
        data: { taskId: task.id, taskStatus: task.status },
    });
    return events;
}

@Controller("api/v1/legal")
export class LegalStreamController implements OnApplicationBootstrap, OnModuleDestroy {
    private activeStreams = new Map<string, {
        promise: Promise<void>;
        unsubscribe: () => void;
        bus: any;
        userId: string;
        sessionId?: string;
        taskId?: string;
        isCancelled?: boolean;
        leaseLost?: boolean;
    }>();
    private readonly launchingTaskIds = new Set<string>();
    private readonly workerId = `gateway_${process.env.HOSTNAME || "local"}_${crypto.randomUUID().replace(/-/g, "")}`;
    private workerTimer: NodeJS.Timeout | null = null;
    private drainingRunnableTasks = false;
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly memoryService: MemoryService,
        private readonly termsService: TermsService,
        private readonly agentClientService: AgentClientService,
        private readonly storeService: StoreService,
        private readonly workflowTaskService: WorkflowTaskService
    ) { }

    onApplicationBootstrap() {
        void this.drainRunnableTasks();
        this.workerTimer = setInterval(() => void this.drainRunnableTasks(), 5000);
        this.workerTimer.unref?.();
    }

    onModuleDestroy() {
        if (this.workerTimer) clearInterval(this.workerTimer);
        this.workerTimer = null;
    }

    private async drainRunnableTasks() {
        if (this.drainingRunnableTasks) return;
        this.drainingRunnableTasks = true;
        try {
            const tasks = await this.workflowTaskService.listRunnable(20);
            const userIds = Array.from(new Set(tasks.map(task => task.userId)));
            const users = userIds.length > 0
                ? await this.storeService.users.find({ id: { $in: userIds } }).toArray()
                : [];
            const usersById = new Map(users.map(user => [user.id, user]));
            for (const task of tasks) {
                const user = usersById.get(task.userId);
                if (user) this.launchTaskExecution(task, user);
            }
        } catch (error: any) {
            console.error(`[WorkflowTaskWorker] Failed to drain runnable tasks: ${error?.message || error}`);
        } finally {
            this.drainingRunnableTasks = false;
        }
    }

    private launchTaskExecution(task: StoredWorkflowTask, user: StoredUser) {
        if (!["queued", "retryable"].includes(task.status)) return;
        if (this.launchingTaskIds.has(task.id) || this.activeStreams.has(task.threadId)) return;
        this.launchingTaskIds.add(task.id);

        queueMicrotask(() => {
            const raw = new EventEmitter() as EventEmitter & {
                writeHead: (...args: any[]) => void;
                flushHeaders: () => void;
                write: (...args: any[]) => boolean;
                end: (...args: any[]) => void;
            };
            raw.writeHead = () => {};
            raw.flushHeaders = () => {};
            raw.write = () => true;
            raw.end = () => {};
            const backgroundRequest = { headers: {}, raw } as unknown as FastifyRequest;
            const backgroundReply: any = {
                raw,
                statusCode: 200,
                status(code: number) {
                    this.statusCode = code;
                    return this;
                },
                send(payload: unknown) {
                    if (this.statusCode >= 400) {
                        console.warn(`[WorkflowTaskWorker] task=${task.id} launch returned status=${this.statusCode} payload=${JSON.stringify(payload)}`);
                    }
                    return payload;
                },
            };
            void this.stream(
                backgroundRequest,
                backgroundReply as FastifyReply,
                task.query,
                task.sessionId,
                task.caseId,
                task.id,
                user,
            ).catch((error: any) => {
                console.error(`[WorkflowTaskWorker] task=${task.id} execution failed: ${error?.message || error}`);
            }).finally(() => {
                this.launchingTaskIds.delete(task.id);
            });
        });
    }

    private async waitForActiveTask(threadId: string, timeoutMs = 3000) {
        const startedAt = Date.now();
        while (!this.activeStreams.has(threadId) && Date.now() - startedAt < timeoutMs) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return this.activeStreams.has(threadId);
    }

    private async endWithTerminalTaskReplay(reply: FastifyReply, task: StoredWorkflowTask) {
        const [assistantMessage, checkpoints] = await Promise.all([
            this.casesService.getWorkflowTaskAssistantMessage(task.id),
            this.workflowTaskService.listCheckpoints(task.id),
        ]);
        const events = buildTerminalTaskReplayEvents(task, assistantMessage, checkpoints);
        for (let index = 0; index < events.length; index += 1) {
            const payload = `data: ${JSON.stringify(events[index])}\n\n`;
            if (index === events.length - 1) reply.raw.end(payload);
            else reply.raw.write(payload);
        }
    }

    @Post("tasks")
    async createTask(
        @Req() request: FastifyRequest,
        @Body() body: { idempotencyKey?: string; query?: string; sessionId?: string; caseId?: string }
    ) {
        const user = await this.authService.requireUser(request);
        const headerKey = request.headers["idempotency-key"];
        const idempotencyKey = String(body?.idempotencyKey || (Array.isArray(headerKey) ? headerKey[0] : headerKey) || "").trim();
        const result = await this.workflowTaskService.create({
            idempotencyKey,
            orgId: user.orgId,
            userId: user.id,
            query: String(body?.query || ""),
            sessionId: body?.sessionId,
            caseId: body?.caseId,
        });
        this.launchTaskExecution(result.task, user);
        return { task: result.task, created: result.created };
    }

    @Get("tasks")
    async listTasks(
        @Req() request: FastifyRequest,
        @Query("sessionId") sessionId?: string,
        @Query("limit") limit?: string,
    ) {
        const user = await this.authService.requireUser(request);
        return {
            tasks: await this.workflowTaskService.listOwned(user.id, sessionId, Number(limit || 20)),
        };
    }

    @Get("tasks/:taskId")
    async getTask(@Req() request: FastifyRequest, @Param("taskId") taskId: string) {
        const user = await this.authService.requireUser(request);
        const task = await this.workflowTaskService.getOwned(taskId, user.id);
        return { task: await this.workflowTaskService.recoverExpiredLease(task) };
    }

    @Get("tasks/:taskId/history")
    async getTaskHistory(
        @Req() request: FastifyRequest,
        @Param("taskId") taskId: string,
        @Query("afterSeq") afterSeq?: string,
    ) {
        const user = await this.authService.requireUser(request);
        await this.workflowTaskService.getOwned(taskId, user.id);
        return { events: await this.workflowTaskService.listEvents(taskId, Number(afterSeq || 0)) };
    }

    @Get("tasks/:taskId/events")
    async streamTaskEvents(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Param("taskId") taskId: string,
    ) {
        const user = await this.authService.requireUser(request);
        const loaded = await this.workflowTaskService.getOwned(taskId, user.id);
        let task = await this.workflowTaskService.recoverExpiredLease(loaded);
        if (task.status === "queued" || task.status === "retryable") {
            this.launchTaskExecution(task, user);
            await this.waitForActiveTask(task.threadId);
            task = await this.workflowTaskService.getOwned(taskId, user.id);
        }
        if (task.status === "awaiting_input") {
            reply.raw.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Thread-Id": task.threadId,
                ...(task.sessionId ? { "X-Session-Id": task.sessionId } : {}),
                "X-Task-Id": task.id,
            });
            reply.raw.write(`data: ${JSON.stringify({ type: "task_snapshot", data: { task } })}\n\n`);
            reply.raw.write(`data: ${JSON.stringify({
                type: "terminology_preflight",
                data: {
                    status: "success",
                    candidates: task.terminologyPreflight?.candidates || [],
                    awaitingConfirmation: true,
                },
            })}\n\n`);
            reply.raw.end(`data: ${JSON.stringify({ type: "done", data: { taskId, taskStatus: task.status } })}\n\n`);
            return;
        }
        if (this.workflowTaskService.isTerminal(task.status)) {
            reply.raw.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Thread-Id": task.threadId,
                ...(task.sessionId ? { "X-Session-Id": task.sessionId } : {}),
                "X-Task-Id": task.id,
            });
            await this.endWithTerminalTaskReplay(reply, task);
            return;
        }
        if (!this.activeStreams.has(task.threadId)) {
            reply.raw.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Thread-Id": task.threadId,
                ...(task.sessionId ? { "X-Session-Id": task.sessionId } : {}),
                "X-Task-Id": task.id,
            });
            reply.raw.write(`data: ${JSON.stringify({ type: "task_snapshot", data: { task } })}\n\n`);
            reply.raw.write(`data: ${JSON.stringify({ type: "task_waiting", data: { taskId, status: task.status, retryAfterMs: 1500 } })}\n\n`);
            reply.raw.end(`data: ${JSON.stringify({ type: "done", data: { taskId, taskStatus: task.status } })}\n\n`);
            return;
        }
        return this.stream(request, reply, task.query, task.sessionId, task.caseId, task.id);
    }

    @Post("tasks/:taskId/retry")
    async retryTask(@Req() request: FastifyRequest, @Param("taskId") taskId: string) {
        const user = await this.authService.requireUser(request);
        const task = await this.workflowTaskService.retry(taskId, user.id);
        this.launchTaskExecution(task, user);
        return { task };
    }

    @Post("tasks/:taskId/terminology")
    async confirmTaskTerminology(
        @Req() request: FastifyRequest,
        @Param("taskId") taskId: string,
        @Body() body: { terms?: Array<{ terms?: { zh?: string; en?: string; ja?: string; ko?: string }; zh?: string; en?: string; ja?: string; ko?: string; domain?: string; sourceLanguage?: "zh" | "en" | "ja" | "ko"; targetLanguage?: "zh" | "en" | "ja" | "ko"; confidence?: number; confirmationLevel?: "unreviewed" | "suggested" | "confirmed" | "rejected" }> },
    ) {
        const user = await this.authService.requireUser(request);
        const task = await this.workflowTaskService.getOwned(taskId, user.id);
        if (task.status !== "awaiting_input") return { task, saved: 0 };

        let saved = 0;
        for (const candidate of Array.isArray(body?.terms) ? body.terms.slice(0, 100) : []) {
            const terms = {
                zh: String(candidate?.terms?.zh ?? candidate?.zh ?? "").trim().slice(0, 500),
                en: String(candidate?.terms?.en ?? candidate?.en ?? "").trim().slice(0, 500),
                ja: String(candidate?.terms?.ja ?? candidate?.ja ?? "").trim().slice(0, 500),
                ko: String(candidate?.terms?.ko ?? candidate?.ko ?? "").trim().slice(0, 500),
            };
            if (Object.values(terms).filter(Boolean).length < 2) continue;
            await this.termsService.addTerm(user.orgId, user.id, {
                terms,
                domain: String(candidate?.domain || "通用").trim().slice(0, 100) || "通用",
                source: "source_preflight",
                sourceLanguage: candidate.sourceLanguage,
                targetLanguage: candidate.targetLanguage,
                projectId: task.caseId,
                confidence: candidate.confidence,
                confirmationLevel: candidate.confirmationLevel || "confirmed",
            });
            saved += 1;
        }
        const resumedTask = await this.workflowTaskService.confirmTerminology(taskId, user.id);
        this.launchTaskExecution(resumedTask, user);
        return { task: resumedTask, saved };
    }

    @Post("tasks/:taskId/cancel")
    async cancelTask(@Req() request: FastifyRequest, @Param("taskId") taskId: string) {
        const user = await this.authService.requireUser(request);
        const task = await this.workflowTaskService.getOwned(taskId, user.id);
        const stream = this.activeStreams.get(task.threadId);
        if (stream && stream.userId === user.id) {
            stream.isCancelled = true;
            stream.unsubscribe();
            stream.bus.emit("event", {
                type: "agent_status",
                data: { agent: "system", status: "done", message: "任务已取消", cancelled: true, ts: Date.now() },
            });
            stream.bus.emit("event", { type: "done", data: { cancelled: true, taskId, ts: Date.now() } });
        }
        await this.workflowTaskService.cancel(taskId);
        await this.casesService.purgeWorkflowTaskOutputs(taskId);
        return { success: true };
    }

    @Get("stream")
    async stream(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Query("q") query: string,
        @Query("sessionId") sessionId?: string,
        @Query("caseId") caseId?: string,
        @Query("taskId") taskId?: string,
        authenticatedUser?: StoredUser,
    ) {
        const user = authenticatedUser || await this.authService.requireUser(request);

        let currentSessionId = sessionId;
        let workspaceCaseId = caseId;
        let sessionCaseId: string | undefined;
        let existingSessionFound = false;
        let threadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;
        const startMs = Date.now();
        let workflowTask: StoredWorkflowTask | null = taskId
            ? await this.workflowTaskService.getOwned(taskId, user.id)
            : null;
        if (workflowTask) {
            workflowTask = await this.workflowTaskService.recoverExpiredLease(workflowTask);
            currentSessionId = workflowTask.sessionId || currentSessionId;
            workspaceCaseId = workflowTask.caseId || workspaceCaseId;
            query = workflowTask.query;
            threadId = workflowTask.threadId;
        }

        if (currentSessionId) {
            try {
                const session = await this.casesService.getSession(currentSessionId, user.id);
                existingSessionFound = true;
                if (session?.threadId && !workflowTask) {
                    threadId = session.threadId;
                }
                if (session?.caseId) {
                    sessionCaseId = session.caseId;
                    workspaceCaseId = session.caseId;
                }
            } catch (err) {
                // Ignore and use generated threadId
            }
        }

        const active = this.activeStreams.get(threadId);

        if (!active && !query?.trim() && currentSessionId && existingSessionFound) {
            // A re-attach can race with task completion. Treat that as a clean
            // terminal stream instead of misclassifying it as a new request.
            reply.raw.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Thread-Id": threadId,
                "X-Session-Id": currentSessionId,
            });
            reply.raw.end(`data: ${JSON.stringify({ type: "done", data: {} })}\n\n`);
            return;
        }

        if (!active && !query?.trim()) {
            return reply.status(400).send({ error: "Query parameter 'q' is required for new requests." });
        }

        if (!active && workflowTask && this.workflowTaskService.isTerminal(workflowTask.status)) {
            reply.raw.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Thread-Id": threadId,
                ...(currentSessionId ? { "X-Session-Id": currentSessionId } : {}),
                "X-Task-Id": workflowTask.id,
            });
            await this.endWithTerminalTaskReplay(reply, workflowTask);
            return;
        }

        let slotIndex = -1;
        if (!active) {
            // Check concurrency limit for new tasks using MongoDB atomic insert
            let success = false;
            for (let i = 1; i <= 3; i++) {
                try {
                    await this.storeService.activeStreams.insertOne({
                        userId: user.id,
                        slotIndex: i,
                        threadId,
                        updatedAt: new Date()
                    });
                    success = true;
                    slotIndex = i;
                    break;
                } catch (e: any) {
                    if (e.code !== 11000) throw e; // 11000 is DuplicateKeyError
                }
            }
            if (!success) {
                return reply.status(429).send({ error: "已达到最大任务并发上限 (3个)。您可以先等待旧对话完成，或者点击旧对话的“取消”按钮停止它。" });
            }
        }

        const normalizedQuery = (query || "").trim();
        const canvasRequest = readCanvasParagraphContext(normalizedQuery);
        let isNewSession = false;
        let fallbackSessionTitle = "新对话";
        let sessionTitleUpdatePromise: Promise<void> = Promise.resolve();

        try {
            // Free-form chat starts without a case. It is promoted only after
            // the model emits a concrete canvas signal.
            if (!currentSessionId) {
                isNewSession = true;
                const rawTitle = buildFallbackSessionTitle(canvasRequest.displayQuery || normalizedQuery);
                const requestedPersistentCaseId = caseId && !caseId.startsWith("temp_") && !caseId.startsWith("session_")
                    ? caseId
                    : undefined;
                sessionCaseId = requestedPersistentCaseId;
                fallbackSessionTitle = rawTitle || "新对话";
                currentSessionId = (await this.casesService.createSession(requestedPersistentCaseId, user.id, fallbackSessionTitle, threadId, "placeholder")).id;
            }
            if (workflowTask && currentSessionId) {
                await this.casesService.updateSessionThreadId(currentSessionId, threadId);
                await this.workflowTaskService.attachSession(workflowTask.id, currentSessionId, workspaceCaseId);
                workflowTask = await this.workflowTaskService.getOwned(workflowTask.id, user.id);
            }
        } catch (err: any) {
            if (slotIndex !== -1) {
                await this.storeService.activeStreams.deleteOne({ threadId }).catch(() => {});
            }
            return reply.status(500).send({ error: "Failed to initialize session: " + err.message });
        }

        // ---------------------------------------------------------------
        // CRITICAL: Flush SSE 200 + headers IMMEDIATELY — before any
        // async work (intent classification, doc processing).
        // Without this, the browser's fetch() blocks waiting for HTTP 200
        // and may time out or get killed by proxies.
        // ---------------------------------------------------------------
        reply.raw.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Thread-Id": threadId,
            ...(currentSessionId ? { "X-Session-Id": currentSessionId } : {}),
            ...(workflowTask ? { "X-Task-Id": workflowTask.id } : {}),
        });
        reply.raw.flushHeaders?.();

        // Check if there is already an active stream for this thread
        if (active) {
            console.log(`[LegalStream] Re-attaching client to existing stream for thread=${threadId}`);
            const { bus, promise } = active;
            let sawFinalTaskLifecycle = false;

            const writeReattached = (event: any) => {
                if (
                    event?.type === "done"
                    && event?.data?.taskId
                    && event?.data?.taskStatus
                ) {
                    sawFinalTaskLifecycle = true;
                }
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

            let reattachedClientConnected = true;
            request.raw.on("close", () => {
                reattachedClientConnected = false;
                bus.off("event", onEvent);
            });

            const localHeartbeat = setInterval(() => {
                try {
                    if (reattachedClientConnected) reply.raw.write(`data: ${JSON.stringify({ type: "heartbeat", data: {} })}\n\n`);
                } catch {
                    reattachedClientConnected = false;
                }
            }, 8000);

            try {
                await promise;
            } finally {
                // The worker's model-level `done` can arrive while the durable
                // task snapshot still says `running`. Always finish a reattached
                // subscriber with the persisted lifecycle result, including if
                // it connected during the cache/listener hand-off window.
                if (workflowTask && !sawFinalTaskLifecycle) {
                    const finalizedTask = await this.workflowTaskService
                        .getOwned(workflowTask.id, user.id)
                        .catch(() => null);
                    if (finalizedTask) {
                        for (const event of buildFinalTaskLifecycleEvents(finalizedTask)) {
                            writeReattached(event);
                        }
                    }
                }
                clearInterval(localHeartbeat);
                bus.off("event", onEvent);
                reply.raw.end();
            }
            return;
        }


        if (workflowTask) {
            const claimed = await this.workflowTaskService.claim(workflowTask.id, user.id, this.workerId);
            if (!claimed) {
                reply.raw.write(`data: ${JSON.stringify({
                    type: "task_waiting",
                    data: { taskId: workflowTask.id, status: workflowTask.status, retryAfterMs: 1500 },
                })}\n\n`);
                reply.raw.end(`data: ${JSON.stringify({
                    type: "done",
                    data: { taskId: workflowTask.id, taskStatus: workflowTask.status },
                })}\n\n`);
                return;
            }
            workflowTask = claimed;
        }

        const bus = createBus(threadId);
        
        let clientConnected = true;
        request.raw.on("close", () => {
            // Detach only the browser transport. The collector must keep running so
            // a background task still persists its final reply and canvas artifacts.
            clientConnected = false;
        });

        let taskExecutionError: { code: string; message: string } | null = null;
        let taskExecutionRetryable = true;
        let taskReportedOutcome: { status: "success" | "degraded" | "review_required"; detail?: Record<string, unknown> } | null = null;
        let taskPausedForTerminology = false;
        const write = (event: { type: string; data: any }) => {
            bus.emit("event", event);
            if (workflowTask) {
                if (event.type === "agent_status" && event.data?.status === "error") {
                    taskExecutionError = {
                        code: String(event.data?.code || "LEGAL_STREAM_ERROR"),
                        message: String(event.data?.message || "Legal workflow failed"),
                    };
                    taskExecutionRetryable = event.data?.retryable !== false;
                } else if (event.type === "task_outcome") {
                    const status = String(event.data?.status || "");
                    if (status === "success" || status === "degraded" || status === "review_required") {
                        taskReportedOutcome = { status, detail: event.data };
                    } else if (status === "failed") {
                        taskExecutionError = {
                            code: String(event.data?.code || "WORKFLOW_FAILED"),
                            message: String(event.data?.message || "Legal workflow failed validation"),
                        };
                        taskExecutionRetryable = event.data?.retryable !== false;
                    }
                }
                if (["document_parse_mode", "intent_classification_failed", "task_outcome", "terminology_preflight", "canvas_intent", "case_created", "translation_reconciliation"].includes(event.type)) {
                    void this.workflowTaskService.recordEvent(workflowTask.id, event.type, event.data || {}).catch(() => {});
                }
            }
        };

        // Set up write function
        let finalReplyBuffer = "";
        let finalDraftBuffer = "";
        let finalCanvasIntent: string | null = null;
        const finalVfsFiles: Record<string, string> = {};
        const workflowPersistencePromises: Array<Promise<unknown>> = [];
        const checkpointPersistenceChains = new Map<string, Promise<unknown>>();
        const pendingPatchedCheckpoints = new Map<string, string>();
        const patchCheckpointTimers = new Map<string, NodeJS.Timeout>();
        const patchCheckpointLastSavedAt = new Map<string, number>();
        const vfsRevisions = new Map<string, number>();
        const persistWorkflowMutation = (promise: Promise<unknown>) => {
            workflowPersistencePromises.push(promise.catch(() => undefined));
        };
        const persistWorkflowCheckpoint = (path: string, content: string) => {
            if (!workflowTask?.executionId) return;
            const previous = checkpointPersistenceChains.get(path) || Promise.resolve();
            const next = previous
                .catch(() => undefined)
                .then(() => this.workflowTaskService.saveCheckpoint(
                    workflowTask!.id,
                    workflowTask!.executionId!,
                    workflowTask!.attempt,
                    path,
                    content,
                ));
            checkpointPersistenceChains.set(path, next);
            persistWorkflowMutation(next);
        };
        const flushPatchedCheckpoint = (path: string) => {
            const content = pendingPatchedCheckpoints.get(path);
            if (content === undefined) return;
            pendingPatchedCheckpoints.delete(path);
            const timer = patchCheckpointTimers.get(path);
            if (timer) clearTimeout(timer);
            patchCheckpointTimers.delete(path);
            patchCheckpointLastSavedAt.set(path, Date.now());
            persistWorkflowCheckpoint(path, content);
        };
        const schedulePatchedCheckpoint = (path: string, content: string) => {
            pendingPatchedCheckpoints.set(path, content);
            if (patchCheckpointTimers.has(path)) return;
            const elapsed = Date.now() - (patchCheckpointLastSavedAt.get(path) || 0);
            const delayMs = Math.max(0, 3_000 - elapsed);
            const timer = setTimeout(() => flushPatchedCheckpoint(path), delayMs);
            timer.unref?.();
            patchCheckpointTimers.set(path, timer);
        };
        const flushAllPatchedCheckpoints = () => {
            for (const path of pendingPatchedCheckpoints.keys()) flushPatchedCheckpoint(path);
        };
        let generatedDraft = false;
        let requestCanvasCasePromotion: () => void = () => {};

        const writeToRawReply = (event: { type: string; data: any }) => {
            try {
                if (event.type === "reply_chunk" && event.data?.text) {
                    finalReplyBuffer += event.data.text;
                } else if (event.type === "canvas_intent" && event.data?.intent) {
                    finalCanvasIntent = String(event.data.intent).trim().toLowerCase();
                    requestCanvasCasePromotion();
                } else if (event.type === "vfs_update") {
                    const path = String(event.data?.path || "");
                    const content = typeof event.data?.content === "string" ? event.data.content : "";
                    if (path && isCanvasPersistedVfsPath(path)) {
                        finalVfsFiles[path] = content;
                        if (Number.isInteger(event.data?.revision)) {
                            vfsRevisions.set(path, Number(event.data.revision));
                        }
                        pendingPatchedCheckpoints.delete(path);
                        const timer = patchCheckpointTimers.get(path);
                        if (timer) clearTimeout(timer);
                        patchCheckpointTimers.delete(path);
                        persistWorkflowCheckpoint(path, content);
                    }
                    if (ARTIFACT_VFS_PATHS.has(path)) {
                        generatedDraft = true;
                        requestCanvasCasePromotion();
                        if (path === "draft.txt" && content) {
                            finalDraftBuffer = content;
                        }
                    }
                } else if (event.type === "vfs_patch") {
                    const path = String(event.data?.path || "");
                    const baseRevision = Number(event.data?.baseRevision);
                    const revision = Number(event.data?.revision);
                    const operations = Array.isArray(event.data?.operations)
                        ? event.data.operations as JsonPatchOperation[]
                        : [];
                    const currentRevision = vfsRevisions.get(path) ?? 0;
                    if (!path || !isCanvasPersistedVfsPath(path) || currentRevision !== baseRevision) {
                        throw new Error(`Rejected out-of-order VFS patch for ${path}: expected ${currentRevision}, got ${baseRevision}`);
                    }
                    const currentDocument = JSON.parse(finalVfsFiles[path] || "{}");
                    const nextDocument = applyJsonPatch(currentDocument, operations);
                    const content = JSON.stringify(nextDocument);
                    finalVfsFiles[path] = content;
                    vfsRevisions.set(path, revision);
                    schedulePatchedCheckpoint(path, content);
                    generatedDraft = true;
                    requestCanvasCasePromotion();
                } else if (event.type === "content_chunk") {
                    generatedDraft = true;
                    requestCanvasCasePromotion();
                    if (event.data?.text) {
                        finalDraftBuffer += event.data.text;
                    }
                } else if (event.type === "draft_snapshot" && typeof event.data?.text === "string") {
                    generatedDraft = true;
                    requestCanvasCasePromotion();
                    finalDraftBuffer = event.data.text;
                    finalVfsFiles["draft.txt"] = event.data.text;
                }
                if (clientConnected) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
            } catch {
                clientConnected = false;
            }
        };

        // Early events are cached for re-attachment and also written directly because
        // the collector listener is installed after session/context preparation.
        const writeEarly = (event: { type: string; data: any }) => {
            write(event);
            writeToRawReply(event);
        };

        let casePromotionPromise: Promise<string> | null = null;
        const promoteSessionForCanvas = async (): Promise<string> => {
            if (sessionCaseId) return sessionCaseId;
            if (!currentSessionId) throw new Error("Cannot promote a session before it is created");

            const promotedCase = await this.casesService.promoteSessionToCase(
                currentSessionId,
                user.orgId,
                user.id,
                fallbackSessionTitle || "新案件"
            );
            sessionCaseId = promotedCase.id;

            // A task may have started from the global assistant with a temporary
            // upload namespace. Once its session becomes a real workspace, keep
            // the durable task pointed at that workspace as well so the task list
            // and any later reconnect share the same recoverable destination.
            if (workflowTask) {
                await this.workflowTaskService.attachSession(workflowTask.id, currentSessionId, promotedCase.id);
                workflowTask.caseId = promotedCase.id;
                workflowTask.sessionId = currentSessionId;
            }

            const sessionMessages = await this.casesService.getMessages(currentSessionId);
            const attachedDocIds = uniqueDocIds(sessionMessages.flatMap(message => extractStorageDocIds(message.content || "")));
            if (attachedDocIds.length > 0) {
                await this.documentsService.linkDocumentsToCase(attachedDocIds, user.id, promotedCase.id);
            }

            workspaceCaseId = promotedCase.id;
            write({
                type: "case_created",
                data: {
                    caseId: promotedCase.id,
                    sessionId: currentSessionId,
                    title: promotedCase.title,
                },
            });
            return promotedCase.id;
        };
        requestCanvasCasePromotion = () => {
            if (sessionCaseId || casePromotionPromise) return;
            casePromotionPromise = promoteSessionForCanvas().catch((error) => {
                console.error(`[LegalStream] Failed to promote canvas session ${currentSessionId}: ${error?.message || error}`);
                throw error;
            });
        };

        writeEarly({ type: "connected", data: { threadId, ts: Date.now() } });
        if (workflowTask) {
            writeEarly({ type: "task_snapshot", data: { task: workflowTask } });
        }
        if (currentSessionId) {
            writeEarly({ type: "session_created", data: { sessionId: currentSessionId } });
        }

        const isOaSelectedOption = normalizedQuery.includes("oa_selected_option");
        if (isOaSelectedOption) {
            writeEarly({ type: "canvas_intent", data: { intent: "oa_drafting" } });
        }

        try {
            // A recovered task reuses the original user message instead of duplicating it.
            if (!workflowTask?.userMessagePersistedAt) {
                await this.casesService.saveMessage(
                    currentSessionId,
                    "user",
                    canvasRequest.displayQuery || normalizedQuery,
                    canvasRequest.context ? { canvasContext: canvasRequest.context } : undefined
                );
                if (workflowTask) {
                    await this.workflowTaskService.markUserMessagePersisted(workflowTask.id);
                    workflowTask.userMessagePersistedAt = new Date().toISOString();
                }
            }

            if (isNewSession && currentSessionId) {
                const sessionIdForTitle = currentSessionId;
                sessionTitleUpdatePromise = this.agentClientService
                    .generateSessionTitle(canvasRequest.displayQuery || normalizedQuery)
                    .then((result) => sanitizeSessionTitle(result?.title || "", fallbackSessionTitle))
                    .then((title) => this.casesService.updateGeneratedSessionTitle(sessionIdForTitle, user.id, title))
                    .catch(async (err: any) => {
                        console.warn(
                            `[LegalStream] Async session title generation failed for ${sessionIdForTitle}: ${err?.message || err}`
                        );
                        const fallbackTitle = sanitizeSessionTitle("", fallbackSessionTitle);
                        await this.casesService
                            .updateGeneratedSessionTitle(sessionIdForTitle, user.id, fallbackTitle)
                            .catch((fallbackError: any) => {
                                console.warn(
                                    `[LegalStream] Fallback session title update failed for ${sessionIdForTitle}: ${fallbackError?.message || fallbackError}`
                                );
                            });
                    });
            }
        } catch (err: any) {
            writeEarly({ type: "agent_status", data: { agent: "system", status: "error", code: "SESSION_INIT_FAILED", message: err.message, ts: Date.now() } });
            writeEarly({ type: "done", data: {} });
            if (slotIndex !== -1) {
                await this.storeService.activeStreams.deleteOne({ threadId }).catch(() => {});
            }
            destroyBus(threadId);
            reply.raw.end();
            return;
        }

        let expandedQuery = normalizedQuery;
        let parseMode: ParseMode = "default";
        let classifiedIntent: LegalStreamIntent = "other";
        let isTranslationIntent = false;
        let isOaWorkflow = false;
        let translationTargetLanguage: string | null = null;
        let translationSourceScope: "attached_files" | "inline_text" | "none" = "none";
        const imageBase64Uris: string[] = [];
        const geminiFileRefs: GeminiFileRef[] = [];
        const textDocBlocks: string[] = [];
        const attachmentDocIds: string[] = [];
        let currentTurnAttachmentDocIds: string[] = [];
        const translationSourceParseModeByDocId: Record<string, ParseMode> = {};
        const translationSourceExtractionAuditsByDocId: Record<string, TranslationSourceExtractionAudit> = {};
        const translationSourceTexts: Array<{ docId: string; filename: string; text: string }> = [];
        const oaSourceTexts: OaIndexedSource[] = [];
        const oaReadFailures: OaDocumentReadFailure[] = [];

        // Track the first resolved docId for canvas metadata persistence
        let resolvedDocId: string | null = null;

        let rawMsgs: any[] = [];
        let sessionWorkflow: SessionWorkflowState | null = null;
        let shouldEmitStages = false;
        try {
            if (currentSessionId) {
                rawMsgs = await this.casesService.getMessages(currentSessionId);
                const session = await this.casesService.getSession(currentSessionId, user.id);
                sessionWorkflow = session.workflowContext ?? null;
            }
            currentTurnAttachmentDocIds = extractStorageDocIds(normalizedQuery);
            if (sessionCaseId && currentTurnAttachmentDocIds.length > 0) {
                await this.documentsService.linkDocumentsToCase(currentTurnAttachmentDocIds, user.id, sessionCaseId);
            }
            const currentAttachmentCount = currentTurnAttachmentDocIds.length;
            const hasHistoryFiles = rawMsgs.some((m, idx) => {
                if (idx === rawMsgs.length - 1) return false;
                return /storage:\/\/([^\s/]+)\/([\.\w:-]+)/.test(m.content);
            });
            shouldEmitStages = currentAttachmentCount > 0 || hasHistoryFiles || normalizedQuery.length > 0;
        } catch (err) {
            console.warn(`[LegalStream] Failed to pre-determine complexity: ${err}`);
        }

        // Create and subscribe to the bus BEFORE runLegalStream so events are captured
        let lastRunningProcessingStage: string | null = null;
        let didEmitReplyGenerationStage = false;
        const emitProcessingStage = (stage: string, status: "running" | "done" | "error", extra?: { done?: number; total?: number }) => {
            if (!shouldEmitStages || this.activeStreams.get(threadId)?.isCancelled) return;
            if (status === "running") {
                if (lastRunningProcessingStage && lastRunningProcessingStage !== stage) {
                    write({ type: "processing_stage", data: { stage: lastRunningProcessingStage, status: "done", ts: Date.now() } });
                }
                lastRunningProcessingStage = stage;
            } else if (status === "done" || status === "error") {
                if (lastRunningProcessingStage === stage) {
                    lastRunningProcessingStage = null;
                }
            }
            write({ type: "processing_stage", data: { stage, status, ...extra, ts: Date.now() } });
            if (workflowTask) {
                const persistedStatus = status === "done" ? "success" : status === "error" ? "failed" : "running";
                persistWorkflowMutation(this.workflowTaskService.updateStage(
                    workflowTask.id,
                    stage,
                    persistedStatus,
                    extra,
                    status === "error" ? { code: "STAGE_FAILED", message: `${stage} failed` } : undefined,
                    workflowTask.executionId,
                ));
            }
        };
        const emitWorkflowHeartbeat = async (
            stage: string,
            detail: Record<string, unknown>,
        ) => {
            if (!workflowTask || this.activeStreams.get(threadId)?.isCancelled) return;
            const done = Number(detail.done);
            const total = Number(detail.total);
            const percent = Number(detail.percent);
            console.log(
                `[WorkflowHeartbeat] taskId=${workflowTask.id} stage=${stage} `
                + `done=${Number.isFinite(done) ? done : "n/a"} total=${Number.isFinite(total) ? total : "n/a"} `
                + `percent=${Number.isFinite(percent) ? percent : "n/a"}`,
            );
            write({
                type: "processing_stage",
                data: { stage, status: "running", ...detail, ts: Date.now() },
            });
            await this.workflowTaskService.updateStage(
                workflowTask.id,
                stage,
                "running",
                detail,
                undefined,
                workflowTask.executionId,
            ).catch(() => undefined);
        };
        const documentProgressHeartbeat = (docId: string) => async (progress: {
            stage?: string;
            label?: string;
            percent?: number;
            current?: number;
            total?: number;
        }) => {
            if (!isTranslationIntent) return;
            await emitWorkflowHeartbeat("ocr", {
                docId,
                sourceStage: progress.stage || "text_extracting",
                label: progress.label || "OCR",
                ...(typeof progress.current === "number" ? { done: progress.current } : {}),
                ...(typeof progress.total === "number" ? { total: progress.total } : {}),
                ...(typeof progress.percent === "number" ? { percent: progress.percent } : {}),
            });
        };

        let lastPersistedTranslationPercent = -1;
        const translationProviderUsage = {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            responseCost: 0,
            callCount: 0,
            models: new Set<string>(),
            providers: new Set<string>(),
        };
        const onEvent = (event: any) => {
            if (this.activeStreams.get(threadId)?.isCancelled && event.data?.cancelled !== true) return;

            if (workflowTask && event.type === "translation_progress") {
                const done = Number(event.data?.done);
                const total = Number(event.data?.total);
                const percent = Number(event.data?.percent);
                if (Number.isFinite(done) && Number.isFinite(total) && Number.isFinite(percent) && percent !== lastPersistedTranslationPercent) {
                    lastPersistedTranslationPercent = percent;
                    persistWorkflowMutation(this.workflowTaskService.updateStage(
                        workflowTask.id,
                        "translation",
                        "running",
                        { done, total, percent },
                        undefined,
                        workflowTask.executionId,
                    ));
                }
            }

            if (workflowTask && event.type === "processing_stage") {
                const stage = String(event.data?.stage || "workflow");
                const status = String(event.data?.status || "running");
                if (["running", "done", "error"].includes(status)) {
                    const persistedStatus = status === "done" ? "success" : status === "error" ? "failed" : "running";
                    persistWorkflowMutation(this.workflowTaskService.updateStage(
                        workflowTask.id,
                        stage,
                        persistedStatus,
                        {
                            ...(typeof event.data?.done === "number" ? { done: event.data.done } : {}),
                            ...(typeof event.data?.total === "number" ? { total: event.data.total } : {}),
                        },
                        status === "error" ? { code: "STAGE_FAILED", message: `${stage} failed` } : undefined,
                        workflowTask.executionId,
                    ));
                }
            } else if (workflowTask && event.type === "agent_status" && event.data?.status === "error") {
                taskExecutionError = {
                    code: String(event.data?.code || "LEGAL_STREAM_ERROR"),
                    message: String(event.data?.message || "Legal workflow failed"),
                };
                void this.workflowTaskService.recordEvent(workflowTask.id, "agent_status", event.data || {}).catch(() => {});
            } else if (workflowTask && event.type === "workflow_stage") {
                const status = String(event.data?.status || "running");
                if (["running", "success", "degraded", "failed", "review_required"].includes(status)) {
                    persistWorkflowMutation(this.workflowTaskService.updateStage(
                        workflowTask.id,
                        String(event.data?.stage || "workflow"),
                        status as any,
                        event.data?.detail || {},
                        status === "failed"
                            ? { code: String(event.data?.detail?.code || "WORKFLOW_STAGE_FAILED"), message: String(event.data?.detail?.message || "Workflow stage failed") }
                            : undefined,
                        workflowTask.executionId,
                    ));
                }
                void this.workflowTaskService.recordEvent(workflowTask.id, "workflow_stage", event.data || {}).catch(() => {});
            } else if (workflowTask && event.type === "task_outcome") {
                const status = String(event.data?.status || "");
                if (status === "success" || status === "degraded" || status === "review_required") {
                    taskReportedOutcome = { status, detail: event.data };
                } else if (status === "failed") {
                    taskExecutionError = {
                        code: String(event.data?.code || "WORKFLOW_FAILED"),
                        message: String(event.data?.message || "Legal workflow failed validation"),
                    };
                    taskExecutionRetryable = event.data?.retryable !== false;
                }
                void this.workflowTaskService.recordEvent(workflowTask.id, "task_outcome", event.data || {}).catch(() => {});
            } else if (workflowTask && event.type === "runtime_audit") {
                void this.workflowTaskService.setRuntimeAudit(workflowTask.id, {
                    promptVersion: event.data?.promptVersion,
                    modelVersions: event.data?.modelVersions,
                }).catch(() => {});
            } else if (workflowTask && event.type === "translation_prompt_audit") {
                void this.workflowTaskService.recordEvent(
                    workflowTask.id,
                    "translation_prompt_audit",
                    event.data || {},
                ).catch(() => {});
            }

            if (event.type === "translation_prompt_audit" && event.data?.phase === "completed") {
                translationProviderUsage.promptTokens += Number(event.data?.promptTokens || 0) || 0;
                translationProviderUsage.completionTokens += Number(event.data?.completionTokens || 0) || 0;
                translationProviderUsage.totalTokens += Number(event.data?.totalTokens || 0) || 0;
                translationProviderUsage.responseCost += Number(event.data?.responseCost || 0) || 0;
                translationProviderUsage.callCount += 1;
                if (event.data?.resolvedModel) translationProviderUsage.models.add(String(event.data.resolvedModel));
                if (event.data?.provider) translationProviderUsage.providers.add(String(event.data.provider));
            }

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
                if (shouldEmitStages && lastRunningProcessingStage) {
                    emitProcessingStage(lastRunningProcessingStage, taskExecutionError ? "error" : "done");
                }
                // A durable task is not complete merely because the orchestrator closed
                // one execution stream. The canonical done event is emitted below only
                // after the Mongo-backed task status and final assistant message agree.
                if (workflowTask) return;
            }
            writeToRawReply(event);
        };
        bus.on("event", onEvent);

        // Start heartbeat IMMEDIATELY using data: format (not SSE comment)
        // so that proxies and browsers treat it as real traffic.
        let sseHeartbeat: ReturnType<typeof setInterval> | undefined = setInterval(() => {
            try {
                if (clientConnected) reply.raw.write(`data: ${JSON.stringify({ type: "heartbeat", data: {} })}\n\n`);
            } catch {
                clientConnected = false;
            }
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
            let classifierDocuments: IntentDocumentRef[] = [];

            // Extract previousVfsFiles early to determine current document states
            let previousVfsFiles: Record<string, string> = {};
            const workflowCheckpointPaths = new Set<string>();
            let translationFreshMarkerAttempt: number | undefined;
            for (let i = rawMsgs.length - 1; i >= 0; i--) {
                const msg = rawMsgs[i];
                if (msg.role === "assistant" && msg.content && msg.content.includes("__DRAFT_READY__")) {
                    try {
                        const vfsData = await this.casesService.getCanvasFilesForMessage(msg);
                        if (Object.keys(vfsData).length > 0) {
                            previousVfsFiles = vfsData;
                            break;
                        }
                    } catch {
                        // Ignore a stale Canvas reference and continue scanning older messages.
                    }
                }
            }
            if (workflowTask) {
                const checkpoints = await this.workflowTaskService.listCheckpoints(workflowTask.id);
                for (const checkpoint of checkpoints) {
                    workflowCheckpointPaths.add(checkpoint.path);
                    if (checkpoint.path === TRANSLATION_FRESH_SOURCE_MARKER_PATH) {
                        translationFreshMarkerAttempt = Number(checkpoint.executionAttempt);
                    }
                    if (isCanvasPersistedVfsPath(checkpoint.path)) {
                        previousVfsFiles[checkpoint.path] = checkpoint.content;
                    }
                }
                if (checkpoints.length > 0) {
                    write({
                        type: "task_resume",
                        data: {
                            taskId: workflowTask.id,
                            checkpointCount: checkpoints.length,
                            paths: checkpoints.map(checkpoint => checkpoint.path),
                        },
                    });
                }
            }
            const canvasWorkspace = summarizeCanvasWorkspace(previousVfsFiles);

            try {
                if (shouldEmitStages) {
                    emitProcessingStage("intent_classifying", "running");
                }
                const currentClassifierAttachmentDocIds = currentTurnAttachmentDocIds.length > 0
                    ? currentTurnAttachmentDocIds
                    : extractStorageDocIds(normalizedQuery);
                classifierAttachmentDocIds = [...currentClassifierAttachmentDocIds];
                
                // Collect historical attachments if any
                const historicalAttachments = new Set<string>();
                const lastIdx = rawMsgs.length - 1;
                const startIdx = (rawMsgs[lastIdx]?.content === normalizedQuery) ? lastIdx - 1 : lastIdx;
                for (let i = startIdx; i >= 0; i--) {
                    const historicalIds = extractStorageDocIds(rawMsgs[i]?.content || "");
                    historicalIds.forEach(id => historicalAttachments.add(id));
                }
                
                // Combine them
                classifierAttachmentDocIds = uniqueDocIds([
                    ...classifierAttachmentDocIds,
                    ...Array.from(historicalAttachments)
                ]).slice(0, MAX_FILES_PER_REQUEST);
                
                const currentDocIdSet = new Set(currentClassifierAttachmentDocIds);
                classifierDocuments = await Promise.all(classifierAttachmentDocIds.map(async (docId) => {
                    try {
                        const record = await this.documentsService.getDocumentRecord(docId);
                        return {
                            docId,
                            filename: record.filename || docId,
                            scope: currentDocIdSet.has(docId) ? "current" : "previous",
                        } satisfies IntentDocumentRef;
                    } catch {
                        return {
                            docId,
                            filename: docId,
                            scope: currentDocIdSet.has(docId) ? "current" : "previous",
                        } satisfies IntentDocumentRef;
                    }
                }));
                const classifierQuery = buildIntentClassifierQuery({
                    latestRequest: cleanIntentHistoryContent(normalizedQuery, 3_000) || normalizedQuery,
                    recentConversation: buildRecentIntentContext(rawMsgs.slice(0, -1)),
                    workflow: sessionWorkflow,
                    workspace: canvasWorkspace,
                    documents: classifierDocuments,
                });

                const intent = await this.agentClientService.classifyLegalIntent(classifierQuery);
                classifiedIntent = normalizeLegalStreamIntent(intent?.intent);
                isTranslationIntent = classifiedIntent === "translation";
                isOaWorkflow = classifiedIntent === "patent_oa_strategy" || classifiedIntent === "patent_oa_draft";
                console.log(
                    `[LegalStream] intent decision=${classifiedIntent} active=${sessionWorkflow?.activeIntent || "none"} `
                    + `canvas=${canvasWorkspace.intent || "none"} completeArtifacts=${canvasWorkspace.artifacts.filter(artifact => artifact.status === "complete").length} `
                    + `currentDocs=${currentClassifierAttachmentDocIds.length} previousDocs=${classifierDocuments.filter(document => document.scope === "previous").length}`
                );
                const workflowPatch: Partial<NonNullable<SessionWorkflowState>> = {
                    lastIntent: classifiedIntent,
                    canvasIntent: canvasWorkspace.intent,
                    artifactTitles: canvasWorkspace.artifacts.map((artifact) => artifact.title),
                };
                if (
                    classifiedIntent === "translation" ||
                    classifiedIntent === "patent_oa_strategy" ||
                    classifiedIntent === "patent_oa_draft"
                ) {
                    workflowPatch.activeIntent = classifiedIntent;
                }
                if (currentSessionId) {
                    sessionWorkflow = await this.casesService.updateSessionWorkflowContext(
                        currentSessionId,
                        user.id,
                        workflowPatch,
                    );
                }

                translationTargetLanguage = intent?.targetLanguage || null;
                translationSourceScope = isTranslationIntent
                    ? resolveTranslationSourceScope(intent?.sourceScope, currentClassifierAttachmentDocIds)
                    : "none";
                if (workflowTask) {
                    await this.workflowTaskService.setIntent(
                        workflowTask.id,
                        classifiedIntent,
                        translationTargetLanguage,
                    );
                    workflowTask.intent = classifiedIntent;
                    workflowTask.targetLanguage = translationTargetLanguage || undefined;
                }
                if (isTranslationIntent && !shouldEmitStages) {
                    shouldEmitStages = true;
                    write({ type: "processing_stage", data: { stage: "intent_classifying", status: "running", ts: Date.now() - 500 } });
                }
                if (shouldEmitStages) {
                    emitProcessingStage("intent_classifying", "done");
                }
                // Translation is a canvas-producing delivery flow. Promote it as
                // soon as the LLM has made that decision, before exact document
                // extraction starts, so a long-running file task always has a
                // workspace users can re-enter from the dashboard.
                if (classifiedIntent === "translation") {
                    write({ type: "canvas_intent", data: { intent: "translation" } });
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
            parseMode = resolveBusinessParseMode(classifiedIntent);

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

            const extractedIds = currentTurnAttachmentDocIds.length > 0
                ? currentTurnAttachmentDocIds
                : extractStorageDocIds(query);
            for (const docId of extractedIds) {
                if (!attachmentDocIds.includes(docId)) {
                    attachmentDocIds.push(docId);
                }
            }

            const classifierDocIdsForContext = isTranslationIntent && translationSourceScope === "attached_files"
                ? selectAttachmentDocIdsForTranslation(currentTurnAttachmentDocIds, classifierAttachmentDocIds)
                : classifierAttachmentDocIds;

            if (
                classifierDocIdsForContext.length > 0 &&
                (
                    (isTranslationIntent && translationSourceScope === "attached_files") ||
                    classifiedIntent === "patent_oa_strategy" ||
                    classifiedIntent === "patent_oa_draft"
                )
            ) {
                for (const docId of classifierDocIdsForContext) {
                    if (!attachmentDocIds.includes(docId)) {
                        attachmentDocIds.push(docId);
                    }
                }
            }

            // Guard: limit file count per request
            if (attachmentDocIds.length > MAX_FILES_PER_REQUEST) {
                taskExecutionError = {
                    code: "ATTACHMENT_LIMIT_EXCEEDED",
                    message: `The task contains ${attachmentDocIds.length} attachments; the verified limit is ${MAX_FILES_PER_REQUEST}.`,
                };
                taskExecutionRetryable = false;
                if (workflowTask) {
                    await this.workflowTaskService.updateStage(
                        workflowTask.id,
                        "file_coverage",
                        "failed",
                        { attachmentCount: attachmentDocIds.length, maximum: MAX_FILES_PER_REQUEST },
                        taskExecutionError,
                        workflowTask.executionId,
                    );
                }
                write({
                    type: "reply_chunk",
                    data: { text: `⚠️ 单次最多支持 ${MAX_FILES_PER_REQUEST} 个文件，当前附件数量为 ${attachmentDocIds.length}。请减少文件后重试。` }
                });
                write({ type: "done", data: { taskStatus: "failed", code: taskExecutionError.code } });
                return;
            }

            const hasResumableTranslationCheckpoint = [...workflowCheckpointPaths].some(filePath => (
                filePath === "draft_segments.json"
                || (filePath.startsWith("translations/") && filePath.endsWith("/draft_segments.json"))
            ));
            const markerCoversCurrentAttempt = Boolean(
                workflowTask
                && Number.isFinite(translationFreshMarkerAttempt)
                && translationFreshMarkerAttempt === workflowTask.attempt
            );
            if (
                isTranslationIntent
                && !markerCoversCurrentAttempt
                && !hasResumableTranslationCheckpoint
            ) {
                previousVfsFiles = discardReusableTranslationArtifacts(previousVfsFiles);
                const refreshStartedAt = Date.now();
                for (const docId of attachmentDocIds) {
                    await this.documentsService.rebuildExactDocumentText(docId);
                }
                if (workflowTask?.executionId) {
                    const markerContent = JSON.stringify({
                        version: 1,
                        attachmentDocIds,
                        refreshedAt: new Date().toISOString(),
                    });
                    const saved = await this.workflowTaskService.saveCheckpoint(
                        workflowTask.id,
                        workflowTask.executionId,
                        workflowTask.attempt,
                        TRANSLATION_FRESH_SOURCE_MARKER_PATH,
                        markerContent,
                    );
                    if (saved) {
                        workflowCheckpointPaths.add(TRANSLATION_FRESH_SOURCE_MARKER_PATH);
                        translationFreshMarkerAttempt = workflowTask.attempt;
                    }
                }
                console.log(
                    `[LegalStream] Fresh translation source prepared taskId=${workflowTask?.id || "ephemeral"} `
                    + `documents=${attachmentDocIds.length} elapsedMs=${Date.now() - refreshStartedAt}`,
                );
            }

            if (attachmentDocIds.length > 0) {
                emitProcessingStage("file_parsing", "running", { done: 0, total: attachmentDocIds.length });
            }
            const emitTranslationExtractionFailure = (docId: string, filename: string, err: any) => {
                const report = buildTranslationSourceExtractionFailureReport({
                    docId,
                    filename,
                    error: err,
                    completedAudits: Object.values(translationSourceExtractionAuditsByDocId),
                });
                const content = JSON.stringify(report, null, 2);
                write({ type: "translation_reconciliation", data: report });
                write({ type: "vfs_update", data: { path: "translation_reconciliation.json", content } });
                console.error(
                    `[LegalStream] translation source reconciliation status=failed phase=source_extraction `
                    + `docId=${docId} unresolved=${report.unresolvedExtractionInputIds?.length || 0} `
                    + `policySkipped=${report.skippedByExtractionPolicyInputIds?.length || 0}`
                );
            };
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
                            cancelOnTimeout: isTranslationIntent,
                            onProgress: documentProgressHeartbeat(docId),
                        });
                        filename = result.filename;
                        text = result.text;
                        const latestRecord = await this.documentsService.getDocumentRecord(docId);
                        const extractionAudit = latestRecord.extractionAuditByMode?.exact;
                        if (extractionAudit) translationSourceExtractionAuditsByDocId[docId] = extractionAudit;
                    } catch (err: any) {
                        if (!isTranslationIntent) {
                            console.warn(
                                `[LegalStream] Non-translation Word attachment text extraction failed for ${docRecord.filename}; continuing with other attachments: ${err?.message || err}`
                            );
                            if (!isOaWorkflow) {
                                textDocBlocks.push(`[附件文档: ${filename}]\n(该附件文本解析失败，已继续基于其它可解析附件处理：${err?.message || err})`);
                            }
                            if (isOaWorkflow) {
                                oaReadFailures.push({
                                    docId,
                                    filename,
                                    code: String(err?.code || "DOCUMENT_READ_FAILED"),
                                    message: String(err?.message || err),
                                });
                            }
                        } else {
                            if (sourceParseMode !== "exact") throw err;
                            console.warn(
                                `[LegalStream] Exact Word translation extraction failed for ${docRecord.filename}; blocking translation: ${err?.message || err}`
                            );
                            emitTranslationExtractionFailure(docId, docRecord.filename, err);
                            throwExactTranslationExtractionError(docRecord.filename, err);
                        }
                    }

                    if (shouldInlineExtractedDocument(isTranslationIntent, text)) {
                        textDocBlocks.push(`[附件文档: ${filename}]\n${text.trim().substring(0, MAX_INLINE_DOCUMENT_CHARS)}`);
                    }
                    if (isTranslationIntent && text.trim()) {
                        translationSourceTexts.push({ docId, filename, text });
                    }
                    if (isOaWorkflow && text.trim()) {
                        oaSourceTexts.push({ docId, filename, text, parseMode: sourceParseMode });
                    }
                } else {
                    let uploadState: GeminiUploadState = "skipped";
                    let uploadedGeminiFileRef: { uri: string; name: string; mimeType: string; displayName: string } | null = null;

                    if (!isTranslationIntent && isGeminiFileUploadAvailable()) {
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
                                cancelOnTimeout: isTranslationIntent,
                                onProgress: documentProgressHeartbeat(docId),
                            });
                            filename = result.filename;
                            text = result.text;
                            const latestRecord = await this.documentsService.getDocumentRecord(docId);
                            const extractionAudit = latestRecord.extractionAuditByMode?.exact;
                            if (extractionAudit) translationSourceExtractionAuditsByDocId[docId] = extractionAudit;
                        } catch (err: any) {
                            if (!isTranslationIntent) {
                                console.warn(
                                    `[LegalStream] Non-translation attachment text extraction failed for ${docRecord.filename}; continuing with other attachments: ${err?.message || err}`
                                );
                                if (!isOaWorkflow) {
                                    textDocBlocks.push(`[附件文档: ${filename}]\n(该附件文本解析失败，已继续基于其它可解析附件处理：${err?.message || err})`);
                                }
                                if (isOaWorkflow) {
                                    oaReadFailures.push({
                                        docId,
                                        filename,
                                        code: String(err?.code || "DOCUMENT_READ_FAILED"),
                                        message: String(err?.message || err),
                                    });
                                }
                            } else {
                                if (sourceParseMode !== "exact") throw err;
                                console.warn(
                                    `[LegalStream] Exact translation extraction failed for ${docRecord.filename}; blocking translation: ${err?.message || err}`
                                );
                                emitTranslationExtractionFailure(docId, docRecord.filename, err);
                                throwExactTranslationExtractionError(docRecord.filename, err);
                            }
                        }
                        if (shouldInlineExtractedDocument(isTranslationIntent, text)) {
                            textDocBlocks.push(`[附件文档: ${filename}]\n${text.trim().substring(0, MAX_INLINE_DOCUMENT_CHARS)}`);
                        }
                        if (isTranslationIntent && text.trim()) {
                            translationSourceTexts.push({ docId, filename, text });
                        }
                        if (isOaWorkflow && text.trim()) {
                            oaSourceTexts.push({ docId, filename, text, parseMode: sourceParseMode });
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
            if (isTranslationIntent && workflowTask && attachmentDocIds.length > 0) {
                const extractionAudits = Object.values(translationSourceExtractionAuditsByDocId);
                const completedUnits = extractionAudits.reduce(
                    (sum, audit) => sum + (audit.completedInputIds?.length || 0),
                    0,
                );
                const expectedUnits = extractionAudits.reduce(
                    (sum, audit) => sum + Math.max(
                        Number(audit.eligibleInputCount || 0),
                        Number(audit.inputObjectCount || 0),
                    ),
                    0,
                );
                // OCR progress heartbeats intentionally use their own durable stage.
                // Close it only after every exact source has returned; otherwise a
                // successful translation is falsely downgraded at task finalization.
                await this.workflowTaskService.updateStage(
                    workflowTask.id,
                    "ocr",
                    "success",
                    {
                        done: expectedUnits > 0 ? completedUnits : attachmentDocIds.length,
                        total: expectedUnits > 0 ? expectedUnits : attachmentDocIds.length,
                        documentCount: translationSourceTexts.length,
                    },
                    undefined,
                    workflowTask.executionId,
                );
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
            const shouldHydrateHistoricDocs =
                classifiedIntent === "patent_oa_strategy" ||
                classifiedIntent === "patent_oa_draft";
            if (shouldHydrateHistoricDocs) {
                for (const msg of rawMsgs) {
                    const historyDocRegex = /storage:\/\/([^\s/]+)\/([^\s]+)/g;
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

                        if (!isWordDocumentExtension(extension) && isGeminiFileUploadAvailable()) {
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
            const terminologyCase = workspaceCaseId
                ? await this.casesService.getCase(workspaceCaseId, user.orgId, user.id).catch(() => null)
                : null;
            const allTerms = await this.termsService.listTerms(user.orgId, user.id);
            const terms = allTerms.filter(term =>
                term.status !== "quarantined" &&
                term.confirmationLevel !== "rejected" &&
                term.isPreferred !== false &&
                (!term.projectId || term.projectId === workspaceCaseId) &&
                (!term.patentFamilyId || term.patentFamilyId === terminologyCase?.patentNo)
            );
            if (isTranslationIntent && workflowTask && !workflowTask.terminologyPreflight) {
                const sourceText = (
                    translationSourceTexts.length > 0
                        ? translationSourceTexts.map(source => `[${source.filename}]\n${source.text}`).join("\n\n")
                        : expandedQuery
                );
                if (sourceText.trim()) {
                    const skipTerminologyPreflight = !shouldRunTerminologyPreflight(
                        translationSourceTexts.length,
                        sourceText.length,
                    );
                    if (skipTerminologyPreflight) {
                        const skipReason = translationSourceTexts.length > 1 ? "multiple_documents" : "large_source";
                        await this.workflowTaskService.saveTerminologyPreflight(workflowTask.id, "success", [], workflowTask.executionId);
                        await this.workflowTaskService.updateStage(workflowTask.id, "terminology_preflight", "success", {
                            skipped: true,
                            reason: skipReason,
                            sourceDocumentCount: translationSourceTexts.length,
                            sourceCharacters: sourceText.length,
                        }, undefined, workflowTask.executionId);
                        workflowTask.terminologyPreflight = { status: "success", candidates: [] };
                        write({
                            type: "terminology_preflight",
                            data: { status: "success", candidates: [], skipped: true, reason: skipReason },
                        });
                    } else {
                        await this.workflowTaskService.updateStage(workflowTask.id, "terminology_preflight", "running", {
                            sourceDocumentCount: translationSourceTexts.length,
                            sourceCharacters: sourceText.length,
                        }, undefined, workflowTask.executionId);
                        try {
                            const supportedTargetLanguage = ["zh", "en", "ja", "ko"].includes(String(translationTargetLanguage || ""))
                                ? translationTargetLanguage as "zh" | "en" | "ja" | "ko"
                                : undefined;
                            const extraction = await this.agentClientService.extractTerminologyFromSource({
                                sourceText,
                                targetLanguage: supportedTargetLanguage,
                                maxTerms: 50,
                                existingTerminology: terms.map(term => ({
                                    terms: term.terms,
                                    zh: term.zh,
                                    en: term.en,
                                    ja: term.ja,
                                    ko: term.ko,
                                })),
                            });
                            const candidates = (Array.isArray(extraction?.terms) ? extraction.terms : [])
                                .filter((candidate: unknown) => candidate && typeof candidate === "object")
                                .slice(0, 50) as Array<Record<string, unknown>>;
                            if (candidates.length > 0) {
                                await this.workflowTaskService.awaitTerminologyInput(
                                    workflowTask.id,
                                    candidates,
                                    workflowTask.executionId,
                                    {
                                        scannedCharacters: Number(extraction?.scannedCharacters || sourceText.length),
                                        chunkCount: Number(extraction?.chunkCount || 1),
                                    },
                                );
                                workflowTask.status = "awaiting_input";
                                workflowTask.terminologyPreflight = { status: "success", candidates };
                                taskPausedForTerminology = true;
                                write({
                                    type: "terminology_preflight",
                                    data: { status: "success", candidates, awaitingConfirmation: true },
                                });
                                write({ type: "done", data: { taskId: workflowTask.id, taskStatus: "awaiting_input" } });
                                return;
                            }
                            await this.workflowTaskService.saveTerminologyPreflight(workflowTask.id, "success", [], workflowTask.executionId);
                            await this.workflowTaskService.updateStage(workflowTask.id, "terminology_preflight", "success", {
                                candidateCount: 0,
                                scannedCharacters: Number(extraction?.scannedCharacters || sourceText.length),
                                chunkCount: Number(extraction?.chunkCount || 1),
                            }, undefined, workflowTask.executionId);
                        } catch (error: any) {
                            const preflightError = {
                                code: String(error?.code || "TERMINOLOGY_PREFLIGHT_FAILED"),
                                message: String(error?.message || "Terminology preflight failed"),
                            };
                            await this.workflowTaskService.saveTerminologyPreflight(workflowTask.id, "degraded", [], workflowTask.executionId);
                            await this.workflowTaskService.updateStage(
                                workflowTask.id,
                                "terminology_preflight",
                                "degraded",
                                { continuedWithoutNewCandidates: true },
                                preflightError,
                                workflowTask.executionId,
                            );
                            write({
                                type: "terminology_preflight",
                                data: { status: "degraded", candidates: [], error: preflightError },
                            });
                        }
                    }
                }
            }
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
                    const meta = [
                        t.domain,
                        t.source,
                        t.projectId ? `project=${t.projectId}` : "",
                        t.patentFamilyId ? `family=${t.patentFamilyId}` : "",
                        t.confirmationLevel ? `confirmation=${t.confirmationLevel}` : "",
                        t.version ? `v${t.version}` : "",
                    ].filter(Boolean).join(", ");
                    return pairs ? `- ${pairs}${meta ? ` (${meta})` : ""}` : "";
                }).filter(Boolean).join("\n")
                : "";

            const boundedTextDocBlocks = isOaWorkflow
                ? textDocBlocks.filter(block => String(block || "").trim())
                : limitDocumentContextBlocks(textDocBlocks, MAX_TOTAL_DOCUMENT_CHARS);
            const oaEvidence = isOaWorkflow
                ? buildOaEvidenceIndex(attachmentDocIds, oaSourceTexts, oaReadFailures)
                : null;
            if (workflowTask && oaEvidence) {
                await this.workflowTaskService.setFileAudit(
                    workflowTask.id,
                    oaEvidence.documentIndex.map(document => ({ docId: document.docId, contentHash: document.contentHash })),
                );
                await this.workflowTaskService.updateStage(
                    workflowTask.id,
                    "file_coverage",
                    oaEvidence.coverage.status,
                    oaEvidence.coverage,
                    oaEvidence.coverage.status === "failed"
                        ? { code: "OA_FILE_COVERAGE_FAILED", message: "No OA attachment produced readable text." }
                        : undefined,
                    workflowTask.executionId,
                );
            }
            if (oaEvidence && shouldBlockOaGeneration(oaEvidence.coverage)) {
                taskExecutionError = {
                    code: "OA_FILE_COVERAGE_FAILED",
                    message: "No OA attachment produced readable text.",
                };
                taskExecutionRetryable = true;
                write({
                    type: "workflow_stage",
                    data: {
                        stage: "oa_file_read",
                        status: "failed",
                        detail: {
                            code: taskExecutionError.code,
                            message: taskExecutionError.message,
                            coverage: oaEvidence.coverage,
                        },
                    },
                });
                write({
                    type: "reply_chunk",
                    data: {
                        text: "这次上传的 OA 附件均未能提取出可读正文，系统已停止生成答复策略，避免在缺少原文依据时给出不可靠结论。请稍后重试解析，或重新上传清晰、可读取的文件。",
                    },
                });
                write({
                    type: "agent_status",
                    data: {
                        agent: "system",
                        status: "error",
                        code: taskExecutionError.code,
                        message: taskExecutionError.message,
                        retryable: true,
                    },
                });
                write({ type: "done", data: { taskStatus: "failed", code: taskExecutionError.code } });
                return;
            }
            const caseCatalogRecords = workspaceCaseId
                ? await this.documentsService.listDocumentCatalog(workspaceCaseId, user.id)
                : [];
            const catalogById = new Map(caseCatalogRecords.map((document: any) => [document.id, document]));
            const availableDocuments = classifierDocuments.map(document => {
                const catalog = catalogById.get(document.docId) as any;
                return {
                    ...document,
                    category: catalog?.extractedMeta?.category,
                    summary: catalog?.extractedMeta?.summary,
                    keyContent: catalog?.extractedMeta?.keyContent,
                    citedReferences: catalog?.extractedMeta?.citedReferences,
                    needsReview: catalog?.extractedMeta?.needsReview,
                    sourceScope: catalog?.extractedMeta?.sourceScope,
                    catalogStatus: catalog?.catalogStatus,
                };
            });
            const availableIds = new Set(availableDocuments.map(document => document.docId));
            for (const catalog of caseCatalogRecords as any[]) {
                if (availableIds.has(catalog.id)) continue;
                availableDocuments.push({
                    docId: catalog.id,
                    filename: catalog.filename || catalog.id,
                    scope: "case" as any,
                    category: catalog.extractedMeta?.category,
                    summary: catalog.extractedMeta?.summary,
                    keyContent: catalog.extractedMeta?.keyContent,
                    citedReferences: catalog.extractedMeta?.citedReferences,
                    needsReview: catalog.extractedMeta?.needsReview,
                    sourceScope: catalog.extractedMeta?.sourceScope,
                    catalogStatus: catalog.catalogStatus,
                });
            }
            const promptContext: Record<string, any> = {
                structuredHistory,
                inlineDocumentBlocks: boundedTextDocBlocks,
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
                        source: t.source,
                        sourceLanguage: t.sourceLanguage,
                        targetLanguage: t.targetLanguage,
                        projectId: t.projectId,
                        patentFamilyId: t.patentFamilyId,
                        confidence: t.confidence,
                        confirmationLevel: t.confirmationLevel,
                        version: t.version,
                        isPreferred: t.isPreferred,
                        updatedAt: t.updatedAt,
                    };
                }),
                fileUris: imageBase64Uris,   // vision images
                attachmentDocIds: isTranslationIntent
                    ? (translationSourceScope === "attached_files" ? attachmentDocIds : [])
                    : Array.from(hydratedDocIds),
                documentParseMode: parseMode,
                translationSourceParseModeByDocId,
                translationSourceExtractionAuditsByDocId,
                classifiedIntent,
                translationTargetLanguage,
                orgId: user.orgId,
                userId: user.id,
                previousVfsFiles,
                vfsFilesList: Object.keys(previousVfsFiles),
                availableDocuments,
                canvasWorkspace,
                sessionWorkflow,
                canvasParagraphContext: canvasRequest.context,
                oaDocumentIndex: oaEvidence?.documentIndex,
                oaCoverageManifest: oaEvidence?.coverage,
                workflowExecutionId: workflowTask?.executionId,
            };
            if (workflowTask) {
                await this.workflowTaskService.setRuntimeAudit(workflowTask.id, {
                    permission: {
                        orgId: user.orgId,
                        userId: user.id,
                        ...(workspaceCaseId ? { caseId: workspaceCaseId } : {}),
                        documentIds: Array.from(hydratedDocIds),
                    },
                    thirdPartyProcessing: geminiFileRefs.length > 0 ? [{
                        provider: "Google Gemini File API",
                        transport: "temporary_file_reference",
                        documentIds: attachmentDocIds,
                        retentionPolicy: "not_verified",
                    }] : [],
                });
            }

            if (
                !isTranslationIntent &&
                (classifiedIntent === "patent_oa_strategy" || classifiedIntent === "patent_oa_draft") &&
                boundedTextDocBlocks.length > 0
            ) {
                promptContext.oaDocumentContextText = boundedTextDocBlocks.join("\n\n");
                promptContext.oaDocumentContextSourceCount = boundedTextDocBlocks.length;
                promptContext.oaDocumentContextTitles = boundedTextDocBlocks
                    .map((block) => String(block || "").match(/^\[([^\]\r\n]{1,200})\]/)?.[1]?.trim())
                    .filter((title): title is string => Boolean(title));
            }

            console.log(
                `[LegalStream] promptContext intent=${classifiedIntent} attachments=${promptContext.attachmentDocIds?.length ?? 0} availableDocs=${availableDocuments.length} inlineBlocks=${boundedTextDocBlocks.length} inlineChars=${boundedTextDocBlocks.reduce((sum, block) => sum + String(block || "").length, 0)}`
            );

            // Pass Gemini File API references for real-time inference
            if (geminiFileRefs.length > 0) {
                promptContext.geminiFileRefs = geminiFileRefs;
            }

            // Document processing done — keep the heartbeat running during LLM execution
            // to prevent Caddy/NAT from dropping the connection during long generation pauses.

            if (this.activeStreams.get(threadId)?.isCancelled || this.activeStreams.get(threadId)?.leaseLost) return;
            if (workflowTask?.executionId && !(await this.workflowTaskService.isExecutionWritable(workflowTask.id, workflowTask.executionId))) return;

            const agentRes = this.agentClientService.streamLegalRequest(threadId, expandedQuery, promptContext, bus);
            const streamInfo = this.activeStreams.get(threadId);
            if (streamInfo) {
                streamInfo.unsubscribe = agentRes.unsubscribe;
            }
            await agentRes.promise;
            if (this.activeStreams.get(threadId)?.isCancelled || this.activeStreams.get(threadId)?.leaseLost) return;
            if (workflowTask?.executionId && !(await this.workflowTaskService.isExecutionWritable(workflowTask.id, workflowTask.executionId))) return;
            if (casePromotionPromise) await casePromotionPromise;

            // Persist the agent's finalized answer back into MongoDB
            let finalMsgToSave = finalReplyBuffer.trim();

            if (generatedDraft) {
                requestCanvasCasePromotion();
                if (casePromotionPromise) await casePromotionPromise;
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

            let executionWritable = !workflowTask?.executionId || await this.workflowTaskService.isExecutionWritable(
                workflowTask.id,
                workflowTask.executionId,
            );
            const completionPublishable = !workflowTask || shouldPublishWorkflowCompletion(taskExecutionError);
            if (finalMsgToSave && executionWritable && completionPublishable) {
                const streamInfo = this.activeStreams.get(threadId);
                if (!streamInfo?.isCancelled && !streamInfo?.leaseLost) {
                    const processingEvents = bus.eventCache.filter(e => e.type === "processing_stage").map(e => e.data);
                    const toolEvents = bus.eventCache.filter(e => e.type === "tool_execution").map(e => e.data);
                    await this.casesService.saveMessage(currentSessionId, "assistant", finalMsgToSave.trim(), {
                        processingEvents,
                        toolEvents,
                        ...(workflowTask ? {
                            workflowTaskId: workflowTask.id,
                            workflowExecutionId: workflowTask.executionId,
                        } : {}),
                    }, threadId);
                    if (workflowTask?.executionId && !(await this.workflowTaskService.isExecutionWritable(workflowTask.id, workflowTask.executionId))) {
                        executionWritable = false;
                        await this.casesService.purgeWorkflowTaskOutputs(workflowTask.id);
                    }
                }
            }

            // Record only the visible orchestration envelope here. Durable Base64 VFS files are
            // persistence payloads, not model output, and must never be billed as generated tokens.
            const visibleUsage = estimateVisibleAgentUsage({
                expandedQuery: expandedQuery || "",
                historyContents: structuredHistory.map((message: any) => String(message?.content || "")),
                persistedAssistantContent: finalMsgToSave || "",
            });
            
            if (executionWritable && completionPublishable) await this.storeService.appendUsage({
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
                promptTokens: visibleUsage.promptTokens,
                completionTokens: visibleUsage.completionTokens,
                totalTokens: visibleUsage.totalTokens,
                responseCost: 0,
                promptPreview: normalizedQuery.slice(0, 160),
                error: "",
                ...(workflowTask ? {
                    workflowTaskId: workflowTask.id,
                    workflowExecutionId: workflowTask.executionId,
                } : {}),
            }).catch(() => {});

            if (executionWritable && completionPublishable && translationProviderUsage.callCount > 0) await this.storeService.appendUsage({
                id: `usage_${crypto.randomUUID().replace(/-/g, "")}`,
                userId: user.id,
                userLabel: user.displayName || user.id,
                modelId: Array.from(translationProviderUsage.models).join(",") || "translation-provider",
                provider: Array.from(translationProviderUsage.providers).join(",") || "litellm",
                createdAt: new Date().toISOString(),
                success: true,
                durationMs: Date.now() - startMs,
                useWebSearch: false,
                hasImage: false,
                promptTokens: translationProviderUsage.promptTokens,
                completionTokens: translationProviderUsage.completionTokens,
                totalTokens: translationProviderUsage.totalTokens,
                responseCost: translationProviderUsage.responseCost,
                promptPreview: `translation provider usage (${translationProviderUsage.callCount} calls)`,
                error: "",
                ...(workflowTask ? {
                    workflowTaskId: workflowTask.id,
                    workflowExecutionId: workflowTask.executionId,
                } : {}),
            }).catch(() => {});

            // Translation is a one-shot delivery workflow. Once its draft has
            // been durably published, do not leave a stale activeIntent that can
            // turn a later acknowledgement into an accidental second run.
            if (executionWritable && completionPublishable && generatedDraft && classifiedIntent === "translation") {
                await this.casesService.updateSessionWorkflowContext(
                    currentSessionId,
                    user.id,
                    {
                        activeIntent: null,
                        lastIntent: "translation",
                        canvasIntent: finalCanvasIntent || "translation",
                    },
                ).catch((error: any) => {
                    console.warn(`[LegalStream] Failed to clear completed translation intent: ${error?.message || error}`);
                });
            }

            // After successful generation, background extract long-term preferences
            if (executionWritable && completionPublishable) this.memoryService.extractUserPreferences(user.id, currentSessionId).catch(() => { });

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

            taskExecutionRetryable = err?.retryable !== false;
            write({
                type: "agent_status",
                data: { agent: "system", status: "error", code, message, parseMode, retryable: taskExecutionRetryable },
            });
        } finally {
            await sessionTitleUpdatePromise;
            if (workflowTask && !taskPausedForTerminology) {
                flushAllPatchedCheckpoints();
                await Promise.allSettled(workflowPersistencePromises);
                const cancelled = Boolean(this.activeStreams.get(threadId)?.isCancelled);
                if (cancelled) {
                    await this.workflowTaskService.cancel(workflowTask.id, workflowTask.executionId).catch(() => {});
                    await this.casesService.purgeWorkflowTaskOutputs(workflowTask.id).catch(() => {});
                } else if (taskExecutionError) {
                    await this.workflowTaskService.fail(
                        workflowTask.id,
                        taskExecutionError,
                        taskExecutionRetryable,
                        workflowTask.executionId,
                    ).catch(() => {});
                    // Failed attempts may keep resumable checkpoints, but they must
                    // never leave behind a user-visible assistant completion or usage row.
                    await this.casesService.purgeWorkflowTaskOutputs(workflowTask.id).catch(() => {});
                } else if (taskReportedOutcome) {
                    await this.workflowTaskService.complete(
                        workflowTask.id,
                        taskReportedOutcome.status,
                        taskReportedOutcome.detail,
                        workflowTask.executionId,
                    ).catch(() => {});
                } else {
                    await this.workflowTaskService.complete(workflowTask.id, "success", {
                        sessionId: currentSessionId,
                        caseId: workspaceCaseId,
                    }, workflowTask.executionId).catch(() => {});
                }
            }
            if (workflowTask) {
                const finalizedTask = await this.workflowTaskService.getOwned(workflowTask.id, user.id).catch(() => null);
                if (finalizedTask) {
                    // Publish through the shared bus so every currently attached
                    // browser receives the persisted terminal task state. Writing
                    // only to the background worker reply leaves reattached clients
                    // stuck on the earlier model-level `done(status=running)`.
                    for (const event of buildFinalTaskLifecycleEvents(finalizedTask)) {
                        write(event);
                    }
                }
            }
            if (sseHeartbeat) clearInterval(sseHeartbeat);
            bus.off("event", onEvent);
            reply.raw.end();

            // Cleanup Gemini File API uploads in background (fire-and-forget)
            for (const ref of geminiFileRefs) {
                deleteGeminiFile(ref.name).catch(() => { });
            }
        }
        })();

        this.activeStreams.set(threadId, {
            promise: runPromise,
            unsubscribe: () => {},
            bus,
            userId: user.id,
            sessionId: currentSessionId,
            taskId: workflowTask?.id,
            isCancelled: false,
        });
        
        let dbHeartbeat: NodeJS.Timeout | null = null;
        if (slotIndex !== -1) {
            dbHeartbeat = setInterval(() => {
                this.storeService.activeStreams.updateOne(
                    { threadId },
                    { $set: { updatedAt: new Date() } }
                ).catch(() => {});
                if (workflowTask) {
                    this.workflowTaskService.renewLease(workflowTask.id, workflowTask.executionId || "").then(renewed => {
                        if (renewed) return;
                        const current = this.activeStreams.get(threadId);
                        if (!current) return;
                        current.leaseLost = true;
                        current.unsubscribe();
                    }).catch(() => {});
                }
            }, 30000);
        }

        try {
            await runPromise;
        } finally {
            if (dbHeartbeat) clearInterval(dbHeartbeat);
            this.activeStreams.delete(threadId);
            destroyBus(threadId);
            if (slotIndex !== -1) {
                this.storeService.activeStreams.deleteOne({ threadId }).catch(() => {});
            }
        }
    }

    @Get("sessions/active")
    async getActiveSessions(@Req() request: FastifyRequest) {
        const user = await this.authService.requireUser(request);
        const activeSessionIds = new Set<string>();
        for (const stream of this.activeStreams.values()) {
            if (stream.userId === user.id && !stream.isCancelled && stream.sessionId) {
                activeSessionIds.add(stream.sessionId);
            }
        }
        const recentTasks = await this.workflowTaskService.listOwned(user.id, undefined, 100);
        const sessionTaskStatuses: Record<string, string> = {};
        for (const task of recentTasks) {
            if (!task.sessionId || sessionTaskStatuses[task.sessionId]) continue;
            sessionTaskStatuses[task.sessionId] = task.status;
            if (["queued", "running", "awaiting_input", "retryable"].includes(task.status)) {
                activeSessionIds.add(task.sessionId);
            }
        }
        return { activeSessionIds: Array.from(activeSessionIds), sessionTaskStatuses };
    }

    @Post("sessions/:sessionId/cancel")
    async cancelSession(@Req() request: FastifyRequest, @Param("sessionId") sessionId: string) {
        const user = await this.authService.requireUser(request);
        
        // Find the active stream for this session
        let targetThreadId: string | null = null;
        for (const [threadId, stream] of this.activeStreams.entries()) {
            if (stream.userId === user.id && stream.sessionId === sessionId && !stream.isCancelled) {
                targetThreadId = threadId;
                break;
            }
        }

        if (targetThreadId) {
            const stream = this.activeStreams.get(targetThreadId);
            if (stream) {
                stream.isCancelled = true;
                
                // Save the trace metadata immediately before switching the session's active thread ID
                const processingEvents = stream.bus.eventCache
                    .filter((event: any) => event.type === "processing_stage")
                    .map((event: any) => event.data);
                const toolEvents = stream.bus.eventCache
                    .filter((event: any) => event.type === "tool_execution")
                    .map((event: any) => event.data);
                await this.casesService.saveMessage(sessionId, "assistant", "已取消", {
                    processingEvents,
                    toolEvents,
                    isCancelled: true
                }, targetThreadId).catch(() => {});

                // Stop downstream processing
                stream.unsubscribe();
                stream.bus.emit("event", {
                    type: "agent_status",
                    data: { agent: "system", status: "done", message: "任务已取消", cancelled: true, ts: Date.now() }
                });
                stream.bus.emit("event", { type: "done", data: { cancelled: true, ts: Date.now() } });

                // The Mongo slot can be released immediately. Keep the local cancellation
                // marker until runPromise exits so no late result can be persisted.
                this.storeService.activeStreams.deleteOne({ threadId: targetThreadId }).catch(() => {});
                if (stream.taskId) {
                    await this.workflowTaskService.cancel(stream.taskId).catch(() => {});
                    await this.casesService.purgeWorkflowTaskOutputs(stream.taskId).catch(() => {});
                }
            }
        }

        // Generate a new threadId for the session so future queries run in a clean sandbox
        const newThreadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;
        await this.casesService.updateSessionThreadId(sessionId, newThreadId);

        return { success: true };
    }
}
