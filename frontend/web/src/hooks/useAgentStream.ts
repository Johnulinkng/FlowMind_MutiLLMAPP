"use client";

import { useCallback, useRef, useState } from "react";
import { OA_OPTIONS_BLOCK_REGEX, OA_OPTIONS_MARKER_REGEX, parseOaOptionsJson } from "@/lib/oa-options";
import { withAppBasePath } from "@/lib/app-paths";
import { normalizeCanvasParagraphContext, type CanvasParagraphRevisionEvent } from "@/lib/canvas-revision";
import { applyJsonPatch, type JsonPatchOperation } from "@flowmind/contracts";

export interface TranslationSegmentMeta {
    id: string;
    order: number;
    type: "heading" | "paragraph" | "list_item" | "table_row";
    source?: string;
    pageNumber?: number;
    headingLevel?: number;
    listKind?: "ordered" | "unordered" | "chinese_ordered";
    tableRowIndex?: number;
}

export interface TranslationSegmentEvent {
    id: string;
    order: number;
    target: string;
    batchId: string;
}

export interface OaOptionItem {
    id: string;
    label: string;
    description: string;
    risk: string;
    prompt: string;
}

export interface OaOptionsEvent {
    question: string;
    options: OaOptionItem[];
}

export interface TranslationProgressEvent {
    done: number;
    total: number;
    percent: number;
}

export type AgentStatus = "idle" | "supervisor" | "researcher" | "drafter" | "assistant" | "done" | "error";

export type ProcessingStageCode =
    | "intent_classifying"
    | "file_parsing"
    | "business_processing"
    | "translation"
    | "oa_planning"
    | "reply_generation";

export interface ProcessingStageEvent {
    stage: ProcessingStageCode;
    status: "running" | "done" | "error";
    done?: number;
    total?: number;
    ts: number;
}

export interface ToolEvent {
    id?: string;
    tool_name: string;
    status: "running" | "success" | "error";
    query?: string;
    latency_ms?: number;
    ts: number;
}

export interface AgentStatusEvent {
    id?: string;
    agent: string;
    status: string;
    message: string;
    ts: number;
    retryable?: boolean;
}

export interface VfsFile {
    path: string;
    content: string;
}

export interface AgentStreamState {
    concurrencyLimitExceeded?: boolean;
    agentStatus: AgentStatus;
    statusEvents: AgentStatusEvent[];
    toolEvents: ToolEvent[];
    vfsFiles: Record<string, string>;     // path -> content
    vfsRevisions: Record<string, number>;
    draftChunks: string[];
    draft: string;                         // full draft assembled from chunks
    replyChunks: string[];
    directReply: string;                   // raw inline reply (includes oa_options JSON for persistence)
    visibleReply: string;                  // cleaned reply for display (oa_options block stripped)
    isStreaming: boolean;
    sessionId: string | null;
    taskId: string | null;
    taskStatus: "queued" | "running" | "awaiting_input" | "retryable" | "success" | "degraded" | "failed" | "review_required" | "cancelled" | null;
    terminologyPreflight: { status: "success" | "degraded"; candidates: Array<Record<string, any>>; awaitingConfirmation: boolean; error?: { code?: string; message?: string } } | null;
    promotedCase: { id: string; title: string } | null;
    error: string | null;
    /** Set when backend signals a canvas artifact is being produced */
    canvasIntent: string | null;
    segments: TranslationSegmentMeta[];
    draftSegments: Record<string, TranslationSegmentEvent>;
    translationProgress: TranslationProgressEvent | null;
    translationError: { reason: string; failedSegmentIds: string[] } | null;
    currentStage: ProcessingStageEvent | null;
    processingEvents: ProcessingStageEvent[];
    hasStructuredProcessingStage: boolean;
    /** OA interactive strategy options from the LLM */
    oaOptions: OaOptionsEvent | null;
    /** True while streaming is collecting an oa_options JSON block */
    oaOptionsLoading: boolean;
    /** Paragraph-only AI revision waiting for user accept/reject in the canvas. */
    canvasParagraphRevision: CanvasParagraphRevisionEvent | null;
}

export const INITIAL_STATE: AgentStreamState = {
    agentStatus: "idle",
    statusEvents: [],
    toolEvents: [],
    vfsFiles: {},
    vfsRevisions: {},
    draftChunks: [],
    draft: "",
    replyChunks: [],
    directReply: "",
    visibleReply: "",
    isStreaming: false,
    sessionId: null,
    taskId: null,
    taskStatus: null,
    terminologyPreflight: null,
    promotedCase: null,
    error: null,
    canvasIntent: null,
    segments: [],
    draftSegments: {},
    translationProgress: null,
    translationError: null,
    currentStage: null,
    processingEvents: [],
    hasStructuredProcessingStage: false,
    oaOptions: null,
    oaOptionsLoading: false,
    canvasParagraphRevision: null,
};

const LARGE_TRANSLATION_SEGMENT_THRESHOLD = 300;
const RETRY_VISIBLE_MESSAGE = "译文主体已生成，正在自动补齐遗漏段落并完成完整性校验，请稍候。";

function normalizeTranslationProgress(value: Partial<TranslationProgressEvent> | null | undefined): TranslationProgressEvent | null {
    if (!value || typeof value.done !== "number" || typeof value.total !== "number") return null;
    const done = Math.max(0, value.done);
    const total = Math.max(0, value.total);
    const computedPercent = total > 0
        ? (done >= total ? 100 : Math.min(99, Math.floor((done / total) * 100)))
        : 100;
    return { done, total, percent: computedPercent };
}

/**
 * useAgentStream - connects to the SSE legal agent stream and manages
 * all real-time state for the 3-panel artifact UI.
 *
 * Usage:
 *   const { state, run, abort } = useAgentStream();
 *   await run("劳动合同违约金法律规定是什么？");
 */
export function useAgentStream() {
    const [state, setState] = useState<AgentStreamState>(INITIAL_STATE);
    const abortRef = useRef<AbortController | null>(null);
    const idempotencyRef = useRef<{ fingerprint: string; key: string; createdAt: number } | null>(null);

    const run = useCallback(async (query: string, sessionId?: string, caseId?: string) => {
        const normalizedQuery = query.trim();
        const isAttachOnly = !normalizedQuery && Boolean(sessionId);
        // An empty prompt is only valid when re-attaching to an existing stream.
        // Never let a UI navigation event become a new conversational turn.
        if (!normalizedQuery && !sessionId) {
            setState(prev => ({ ...prev, error: null, isStreaming: false, agentStatus: "idle" }));
            return;
        }
        // Abort any existing stream
        const hadPrevious = !!abortRef.current;
        console.log(`[SSE-DEBUG] run() called, query=${query.slice(0,30)}..., hadPrevious=${hadPrevious}, sessionId=${sessionId}`);
        abortRef.current?.abort();

        // CRITICAL: If we just aborted an active SSE stream, the browser sends
        // HTTP/2 RST_STREAM which can poison the shared TLS connection.
        // A brief pause lets the browser settle the H2 stream before reusing
        // the connection for the next fetch. Without this, the new fetch gets
        // ERR_SSL_PROTOCOL_ERROR because the TLS session is in a broken state.
        if (hadPrevious) {
            await new Promise(r => setTimeout(r, 150));
        }

        const controller = new AbortController();
        abortRef.current = controller;

        const isOaSelected = query.includes("oa_selected_option");
        setState({
            ...INITIAL_STATE,
            isStreaming: true,
            agentStatus: "supervisor",
            sessionId: sessionId || null,
            ...(isOaSelected ? { canvasIntent: "oa_drafting" } : {}),
        });

        let currentSessionId = sessionId;
        let currentTaskId: string | null = null;
        const MAX_CREATE_RETRIES = 2;
        const MAX_STREAM_RECONNECTS = 8;

        if (normalizedQuery) {
            const fingerprint = `${normalizedQuery}\n${sessionId || ""}\n${caseId || ""}`;
            const previousSubmission = idempotencyRef.current;
            const idempotencyKey = previousSubmission &&
                previousSubmission.fingerprint === fingerprint &&
                Date.now() - previousSubmission.createdAt < 10_000
                ? previousSubmission.key
                : globalThis.crypto.randomUUID();
            idempotencyRef.current = { fingerprint, key: idempotencyKey, createdAt: Date.now() };

            for (let createAttempt = 0; createAttempt <= MAX_CREATE_RETRIES; createAttempt += 1) {
                try {
                    const response = await fetch("/api/v1/legal/tasks", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "Idempotency-Key": idempotencyKey,
                        },
                        credentials: "include",
                        cache: "no-store",
                        body: JSON.stringify({
                            idempotencyKey,
                            query: normalizedQuery,
                            sessionId,
                            caseId,
                        }),
                    });
                    if (response.status === 401) {
                        if (typeof window !== "undefined") window.location.href = withAppBasePath("/login");
                        return;
                    }
                    if (!response.ok) {
                        const text = await response.text().catch(() => "");
                        throw new Error(`Task creation failed: ${response.status}${text ? ` — ${text}` : ""}`);
                    }
                    const payload = await response.json();
                    currentTaskId = String(payload?.task?.id || "").trim() || null;
                    currentSessionId = payload?.task?.sessionId || currentSessionId;
                    if (!currentTaskId) throw new Error("Task creation returned no task id.");
                    setState(prev => ({
                        ...prev,
                        taskId: currentTaskId,
                        taskStatus: payload?.task?.status || "queued",
                        sessionId: currentSessionId || null,
                    }));
                    break;
                } catch (error) {
                    if (createAttempt >= MAX_CREATE_RETRIES) {
                        const message = error instanceof Error ? error.message : "Task creation failed";
                        setState(prev => ({ ...prev, error: message, isStreaming: false, agentStatus: "error" }));
                        return;
                    }
                    await new Promise(resolve => setTimeout(resolve, 500 * (createAttempt + 1)));
                }
            }
            // Navigating away only detaches this subscriber. The task already exists
            // and remains recoverable from workflow_tasks.
            if (controller.signal.aborted) return;
        } else if (isAttachOnly && currentSessionId) {
            try {
                const response = await fetch(`/api/v1/legal/tasks?sessionId=${encodeURIComponent(currentSessionId)}&limit=10`, {
                    credentials: "include",
                    cache: "no-store",
                    signal: controller.signal,
                });
                if (response.ok) {
                    const payload = await response.json();
                    const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
                    const resumable = tasks.find((task: any) =>
                        ["queued", "running", "awaiting_input", "retryable"].includes(String(task?.status || ""))
                    );
                    // Re-attach terminal tasks too. Their persisted snapshot is the
                    // source of truth for review_required/degraded/failed after a
                    // refresh, even though no execution needs to resume.
                    const taskToAttach = resumable || tasks[0];
                    if (taskToAttach?.id) {
                        currentTaskId = String(taskToAttach.id);
                        setState(prev => ({
                            ...prev,
                            taskId: currentTaskId,
                            taskStatus: taskToAttach.status,
                        }));
                    }
                }
            } catch (error: any) {
                if (error?.name === "AbortError") return;
                // Compatibility fallback below reattaches through the legacy session route.
            }
        }

        let consecutiveNetworkReconnects = 0;
        let reconnectDelayMs = 0;
        while (!controller.signal.aborted) {
            if (controller.signal.aborted) {
                console.log("[SSE-DEBUG] signal already aborted before reconnect, bailing");
                return;
            }

            const qs = new URLSearchParams();
            qs.set("q", query);
            if (currentSessionId) qs.set("sessionId", currentSessionId);
            if (caseId) qs.set("caseId", caseId);
            const url = currentTaskId
                ? `/api/v1/legal/tasks/${encodeURIComponent(currentTaskId)}/events`
                : `/api/v1/legal/stream?${qs.toString()}`;

            if (reconnectDelayMs > 0) {
                console.log(`[SSE-DEBUG] waiting ${reconnectDelayMs}ms before reconnect`);
                await new Promise(r => setTimeout(r, reconnectDelayMs));
                if (controller.signal.aborted) {
                    console.log(`[SSE-DEBUG] signal aborted during retry wait, bailing`);
                    return;
                }
            }
            reconnectDelayMs = 0;

            try {
                console.log(`[SSE-DEBUG] fetch() starting, networkReconnects=${consecutiveNetworkReconnects}, aborted=${controller.signal.aborted}`);
                const response = await fetch(url, {
                    method: "GET",
                    headers: { Accept: "text/event-stream" },
                    credentials: "include",
                    signal: controller.signal,
                    cache: "no-store",
                });

                if (response.status === 401) {
                    if (typeof window !== "undefined") window.location.href = withAppBasePath("/login");
                    return;
                }

                if (response.status === 429) {
                    setState(prev => ({ ...prev, concurrencyLimitExceeded: true, error: "已达到最大任务并发上限 (3个)。您可以先等待旧对话完成，或者点击旧对话的“取消”按钮停止它。", isStreaming: false, agentStatus: "error" }));
                    return;
                }

                if (response.status === 400 && isAttachOnly) {
                    // Older gateways may still report a completed re-attach as
                    // a missing-query error. The persisted history is already
                    // loaded by the workspace, so this is a clean terminal state.
                    abortRef.current = null;
                    setState(prev => ({ ...prev, error: null, isStreaming: false, agentStatus: "done" }));
                    return;
                }

                if (!response.ok || !response.body) {
                    const text = await response.text().catch(() => "");
                    throw new Error(`Stream failed: ${response.status}${text ? ` — ${text}` : ""}`);
                }

                const headerSessionId = response.headers.get("x-session-id");
                if (headerSessionId) {
                    setState(prev => ({ ...prev, sessionId: headerSessionId }));
                    currentSessionId = headerSessionId;
                }
                const headerTaskId = response.headers.get("x-task-id");
                if (headerTaskId) {
                    currentTaskId = headerTaskId;
                    setState(prev => ({ ...prev, taskId: headerTaskId }));
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                let taskWaiting = false;
                let taskRetryAfterMs = 1500;
                let sawDone = false;

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const chunks = buffer.split("\n\n");
                    buffer = chunks.pop() ?? "";

                    for (const chunk of chunks) {
                        const line = chunk.replace(/^data: /, "").trim();
                        if (!line) continue;

                        let event: { type: string; data: any };
                        try {
                            event = JSON.parse(line);
                        } catch {
                            continue;
                        }

                        if (event.type === "session_created" && event.data?.sessionId) {
                            currentSessionId = event.data.sessionId;
                        }
                        if (event.type === "task_waiting" || event.type === "task_retrying") {
                            taskWaiting = true;
                            const requestedDelay = Number(event.data?.retryAfterMs);
                            if (Number.isFinite(requestedDelay)) {
                                taskRetryAfterMs = Math.min(10_000, Math.max(1_000, requestedDelay));
                            }
                        }
                        if (event.type === "done") {
                            sawDone = true;
                            if (["queued", "running", "retryable"].includes(String(event.data?.taskStatus || ""))) {
                                taskWaiting = true;
                            }
                        }

                        setState(prev => applyEvent(prev, event));
                    }
                }

                if (taskWaiting) {
                    // Do not spend the network retry budget while the server is
                    // explicitly telling us the durable task is still active.
                    consecutiveNetworkReconnects = 0;
                    reconnectDelayMs = taskRetryAfterMs;
                    setState(prev => ({ ...prev, error: null, isStreaming: true, agentStatus: "supervisor" }));
                    console.log(`[SSE] Durable task is still active; reattaching in ${taskRetryAfterMs}ms`);
                    continue;
                }

                if (!sawDone) {
                    throw new Error("Stream ended before the durable task reached a terminal state.");
                }

                // Stream completed successfully — no retry needed
                abortRef.current = null;
                setState(prev => applyEvent(prev, { type: "done", data: { taskId: currentTaskId } }));
                return;
            } catch (err: any) {
                console.log(`[SSE-DEBUG] catch: name=${err.name}, message=${err.message}, networkReconnects=${consecutiveNetworkReconnects}`);
                if (err.name === "AbortError") return;
                // Only retry on network-level failures (not HTTP errors from the server)
                const isNetworkError = !err.message?.startsWith("Stream failed:");
                if (!isNetworkError || consecutiveNetworkReconnects >= MAX_STREAM_RECONNECTS) {
                    setState(prev => ({ ...prev, error: err.message, isStreaming: false, agentStatus: "error" }));
                    return;
                }
                consecutiveNetworkReconnects += 1;
                reconnectDelayMs = 1500;
                console.warn(`[SSE] Stream will reconnect (${consecutiveNetworkReconnects}/${MAX_STREAM_RECONNECTS})`, err.message);
            }
        }
        abortRef.current = null;
    }, []);

    const reset = useCallback(() => {
        abortRef.current?.abort();
        setState(INITIAL_STATE);
    }, []);

    const abort = useCallback(() => {
        abortRef.current?.abort();
        setState(prev => ({ ...prev, isStreaming: false, agentStatus: "idle" }));
    }, []);

    const clearCanvasParagraphRevision = useCallback(() => {
        setState(prev => ({ ...prev, canvasParagraphRevision: null }));
    }, []);

    const confirmTerminology = useCallback(async (terms: Array<Record<string, unknown>>) => {
        const taskId = state.taskId;
        if (!taskId) return;
        const response = await fetch(`/api/v1/legal/tasks/${encodeURIComponent(taskId)}/terminology`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            cache: "no-store",
            body: JSON.stringify({ terms }),
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => "");
            throw new Error(`Terminology confirmation failed: ${response.status}${detail ? ` — ${detail}` : ""}`);
        }
        const payload = await response.json();
        setState(prev => ({
            ...prev,
            terminologyPreflight: null,
            taskStatus: payload?.task?.status || "retryable",
        }));
        await run("", payload?.task?.sessionId || state.sessionId || undefined);
    }, [run, state.sessionId, state.taskId]);

    return { state, run, abort, reset, clearCanvasParagraphRevision, confirmTerminology };
}

export function applyEvent(prev: AgentStreamState, event: { type: string; data: any; id?: string }): AgentStreamState {
    switch (event.type) {
        case "task_snapshot": {
            const task = event.data?.task;
            if (!task) return prev;
            const taskContinues = ["queued", "running", "retryable"].includes(String(task.status || ""));
            const taskFailed = ["failed", "cancelled"].includes(String(task.status || ""));
            const taskSucceeded = ["success", "degraded", "review_required"].includes(String(task.status || ""));
            const taskIsRecovering = taskContinues && (
                prev.agentStatus === "error"
                || Boolean(prev.translationError)
                || Object.values(task.stages || {}).some((raw: any) => raw?.status === "failed")
            );
            const processingEvents = Object.entries(task.stages || {}).reduce<ProcessingStageEvent[]>((events, [stageName, raw]) => {
                const stage = toProcessingStageCode(stageName);
                if (!stage) return events;
                const value = raw as any;
                const terminalSuccess = ["success", "degraded", "review_required"].includes(value?.status);
                const terminalError = ["failed", "cancelled"].includes(value?.status);
                events.push({
                    stage,
                    status: terminalSuccess ? "done" : terminalError && !taskContinues ? "error" : "running",
                    ...(typeof value?.detail?.done === "number" ? { done: value.detail.done } : {}),
                    ...(typeof value?.detail?.total === "number" ? { total: value.detail.total } : {}),
                    ts: Date.parse(value?.startedAt || value?.finishedAt || task.updatedAt) || Date.now(),
                });
                return events;
            }, []);
            const translationDetail = task.stages?.translation?.detail;
            const recoveredTranslationProgress = normalizeTranslationProgress(translationDetail);
            return {
                ...prev,
                taskId: String(task.id || prev.taskId || "") || null,
                taskStatus: task.status || prev.taskStatus,
                terminologyPreflight: task.terminologyPreflight?.candidates?.length
                    ? {
                        status: task.terminologyPreflight.status === "degraded" ? "degraded" : "success",
                        candidates: task.terminologyPreflight.candidates,
                        awaitingConfirmation: task.status === "awaiting_input",
                    }
                    : prev.terminologyPreflight,
                sessionId: task.sessionId || prev.sessionId,
                isStreaming: !["success", "degraded", "failed", "review_required", "cancelled"].includes(task.status),
                agentStatus: taskContinues ? "supervisor" : taskFailed ? "error" : taskSucceeded ? "done" : prev.agentStatus,
                error: taskContinues || taskSucceeded
                    ? null
                    : taskFailed
                        ? String(task.error?.message || prev.error || "任务未能完成")
                        : prev.error,
                processingEvents: processingEvents.length > 0 ? processingEvents : prev.processingEvents,
                currentStage: processingEvents.at(-1) || prev.currentStage,
                translationProgress: recoveredTranslationProgress || prev.translationProgress,
                translationError: taskSucceeded || taskIsRecovering ? null : prev.translationError,
                ...(taskIsRecovering ? {
                    replyChunks: [],
                    directReply: "",
                    visibleReply: RETRY_VISIBLE_MESSAGE,
                } : taskSucceeded && prev.visibleReply === RETRY_VISIBLE_MESSAGE ? { visibleReply: "" } : {}),
            };
        }
        case "task_outcome": {
            const status = String(event.data?.status || "");
            if (!['success', 'degraded', 'review_required'].includes(status)) return prev;
            return { ...prev, taskStatus: status as AgentStreamState["taskStatus"] };
        }
        case "terminology_preflight": {
            return {
                ...prev,
                taskStatus: event.data?.awaitingConfirmation ? "awaiting_input" : prev.taskStatus,
                terminologyPreflight: {
                    status: event.data?.status === "degraded" ? "degraded" : "success",
                    candidates: Array.isArray(event.data?.candidates) ? event.data.candidates : [],
                    awaitingConfirmation: Boolean(event.data?.awaitingConfirmation),
                    error: event.data?.error,
                },
            };
        }
        case "task_waiting": {
            const retryingAfterError = prev.processingEvents.some(stage => stage.status === "error")
                || prev.agentStatus === "error"
                || Boolean(prev.translationError);
            const resumedProcessingEvents = retryingAfterError
                ? prev.processingEvents.map(stage => stage.status === "error" ? { ...stage, status: "running" as const, ts: Date.now() } : stage)
                : prev.processingEvents;
            const resumedCurrentStage = retryingAfterError && prev.currentStage?.status === "error"
                ? { ...prev.currentStage, status: "running" as const, ts: Date.now() }
                : prev.currentStage;
            return {
                ...prev,
                taskId: event.data?.taskId || prev.taskId,
                taskStatus: event.data?.status || "running",
                isStreaming: true,
                agentStatus: "supervisor",
                error: null,
                translationError: retryingAfterError ? null : prev.translationError,
                processingEvents: resumedProcessingEvents,
                currentStage: resumedCurrentStage,
                ...(retryingAfterError ? {
                    replyChunks: [],
                    directReply: "",
                    visibleReply: RETRY_VISIBLE_MESSAGE,
                } : {}),
            };
        }
        case "task_retrying": {
            const attempt = Number(event.data?.attempt || 0);
            const maxAttempts = Number(event.data?.maxAttempts || 0);
            const retryEvent: AgentStatusEvent = {
                id: `task_retry_${attempt || "next"}`,
                agent: "system",
                status: "working",
                message: maxAttempts > 0
                    ? `本轮结果未通过完整性校验，正在继续修补（${Math.min(attempt + 1, maxAttempts)}/${maxAttempts}）`
                    : "本轮结果未通过完整性校验，正在从已保存进度继续修补",
                ts: Date.now(),
                retryable: true,
            };
            const retryStage = prev.currentStage
                ? { ...prev.currentStage, status: "running" as const, ts: Date.now() }
                : null;
            const retryProcessingEvents = prev.processingEvents.map(stage =>
                stage.status === "error" ? { ...stage, status: "running" as const, ts: Date.now() } : stage
            );
            return {
                ...prev,
                taskId: event.data?.taskId || prev.taskId,
                taskStatus: "retryable",
                isStreaming: true,
                agentStatus: "supervisor",
                error: null,
                translationError: null,
                // A failed attempt's prose can claim completion, so discard only
                // that transient reply. Keep VFS/checkpoints and trace visible.
                replyChunks: [],
                directReply: "",
                visibleReply: RETRY_VISIBLE_MESSAGE,
                draftChunks: [],
                statusEvents: upsertById(prev.statusEvents, retryEvent, retryEvent.id),
                currentStage: retryStage,
                processingEvents: retryStage
                    ? upsertProcessingEvent(retryProcessingEvents, retryStage)
                    : retryProcessingEvents,
            };
        }
        case "processing_stage": {
            const stage = toProcessingStageCode(event.data?.stage);
            if (!stage) return prev;
            const status = toProcessingStageStatus(event.data?.status);
            const nextStage = {
                stage,
                status,
                ...(typeof event.data?.done === "number" ? { done: event.data.done } : {}),
                ...(typeof event.data?.total === "number" ? { total: event.data.total } : {}),
                ts: prev.processingEvents.find(e => e.stage === stage)?.ts || Date.now(),
            };
            return {
                ...prev,
                hasStructuredProcessingStage: true,
                currentStage: nextStage,
                processingEvents: upsertProcessingEvent(prev.processingEvents, nextStage),
            };
        }
        case "agent_status": {
            const ev: AgentStatusEvent = { ...event.data, id: event.id };
            const retrying = ev.status === "error" && ev.retryable !== false && Boolean(prev.taskId);
            const displayEvent: AgentStatusEvent = retrying
                ? {
                    ...ev,
                    agent: "system",
                    status: "working",
                    message: "本轮结果正在自动补齐遗漏段落并重新校验",
                }
                : ev;
            const agentStatus: AgentStatus =
                retrying ? "supervisor" : ev.status === "error" ? "error" :
                    (ev.agent as AgentStatus) ?? prev.agentStatus;
            const resumedProcessingEvents = retrying
                ? prev.processingEvents.map(stage => stage.status === "error" ? { ...stage, status: "running" as const, ts: Date.now() } : stage)
                : prev.processingEvents;
            const resumedCurrentStage = retrying && prev.currentStage?.status === "error"
                ? { ...prev.currentStage, status: "running" as const, ts: Date.now() }
                : prev.currentStage;
            return {
                ...prev,
                agentStatus,
                isStreaming: retrying ? true : prev.isStreaming,
                error: retrying
                    ? null
                    : ev.status === "error"
                        ? String(ev.message || prev.error || "任务未能完成")
                        : prev.error,
                statusEvents: upsertById(prev.statusEvents, displayEvent, event.id),
                translationError: retrying ? null : prev.translationError,
                processingEvents: resumedProcessingEvents,
                currentStage: resumedCurrentStage,
                ...(retrying ? {
                    replyChunks: [],
                    directReply: "",
                    visibleReply: RETRY_VISIBLE_MESSAGE,
                } : {}),
            };
        }
        case "session_created": {
            return {
                ...prev,
                sessionId: event.data.sessionId,
            };
        }
        case "case_created": {
            const caseId = String(event.data?.caseId || "").trim();
            if (!caseId) return prev;
            return {
                ...prev,
                promotedCase: {
                    id: caseId,
                    title: String(event.data?.title || "新案件").trim() || "新案件",
                },
            };
        }
        case "tool_execution": {
            const ev: ToolEvent = { ...event.data, id: event.id };
            if (!prev.hasStructuredProcessingStage) {
                const fallbackStage = stageFromToolName(ev.tool_name);
                if (fallbackStage) {
                    const nextStage: ProcessingStageEvent = {
                        stage: fallbackStage,
                        status: ev.status === "running" ? "running" : ev.status === "success" ? "done" : "error",
                        ts: prev.processingEvents.find(e => e.stage === fallbackStage)?.ts || Date.now(),
                    };
                    return {
                        ...prev,
                        toolEvents: upsertById(prev.toolEvents, ev, event.id),
                        currentStage: nextStage,
                        processingEvents: upsertProcessingEvent(prev.processingEvents, nextStage),
                    };
                }
            }
            return { ...prev, toolEvents: upsertById(prev.toolEvents, ev, event.id) };
        }
        case "vfs_update": {
            const path = String(event.data?.path || "");
            const content = typeof event.data?.content === "string" ? event.data.content : "";
            let segments = prev.segments;
            let draftSegments = prev.draftSegments;
            let translationProgress = prev.translationProgress;

            try {
                if (path === "segments.json") {
                    const parsed = JSON.parse(content);
                    if (Array.isArray(parsed)) segments = parsed;
                } else if (path === "draft_segments.json") {
                    const parsed = JSON.parse(content);
                    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                        const segmentMeta = new Map(segments.map(segment => [segment.id, segment]));
                        draftSegments = Object.fromEntries(Object.entries(parsed).flatMap(([id, raw]) => {
                            const value = raw as any;
                            const target = typeof value?.target === "string" ? value.target : "";
                            if (!target) return [];
                            return [[id, {
                                id,
                                order: segmentMeta.get(id)?.order ?? Number.MAX_SAFE_INTEGER,
                                target,
                                batchId: String(value?.batchId || "checkpoint"),
                            } satisfies TranslationSegmentEvent]];
                        }));
                        const done = Object.keys(draftSegments).length;
                        const total = segments.length || translationProgress?.total || done;
                        translationProgress = normalizeTranslationProgress({ done, total }) || translationProgress;
                    }
                }
            } catch {
                // Keep the previous parsed state; the raw VFS file remains available.
            }
            return {
                ...prev,
                vfsFiles: { ...prev.vfsFiles, [path]: content },
                vfsRevisions: Number.isInteger(event.data?.revision)
                    ? { ...prev.vfsRevisions, [path]: Number(event.data.revision) }
                    : prev.vfsRevisions,
                segments,
                draftSegments,
                translationProgress,
            };
        }
        case "vfs_patch": {
            const path = String(event.data?.path || "");
            const baseRevision = Number(event.data?.baseRevision);
            const revision = Number(event.data?.revision);
            const operations = Array.isArray(event.data?.operations)
                ? event.data.operations as JsonPatchOperation[]
                : [];
            if (path !== "draft_segments.json" || (prev.vfsRevisions[path] ?? 0) !== baseRevision) {
                return prev;
            }
            try {
                const rawDraftSegments = Object.fromEntries(
                    Object.entries(prev.draftSegments).map(([id, value]) => [id, {
                        target: value.target,
                        status: "translated",
                        batchId: value.batchId,
                    }]),
                );
                const patched = applyJsonPatch(rawDraftSegments, operations) as Record<string, any>;
                const segmentMeta = new Map(prev.segments.map(segment => [segment.id, segment]));
                const draftSegments = Object.fromEntries(Object.entries(patched).flatMap(([id, value]) => {
                    const target = typeof value?.target === "string" ? value.target : "";
                    if (!target) return [];
                    return [[id, {
                        id,
                        order: segmentMeta.get(id)?.order ?? Number.MAX_SAFE_INTEGER,
                        target,
                        batchId: String(value?.batchId || "patch"),
                    } satisfies TranslationSegmentEvent]];
                }));
                return {
                    ...prev,
                    draftSegments,
                    vfsRevisions: { ...prev.vfsRevisions, [path]: revision },
                };
            } catch {
                // A later authoritative vfs_update or reconnect checkpoint will
                // repair the state; never apply a patch without its exact base.
                return prev;
            }
        }
        case "canvas_intent": {
            if (!prev.hasStructuredProcessingStage) {
                const inferredStage = stageFromCanvasIntent(event.data.intent);
                if (inferredStage) {
                    return {
                        ...prev,
                        canvasIntent: event.data.intent,
                        currentStage: {
                            stage: inferredStage,
                            status: "running",
                            ts: Date.now(),
                        },
                    };
                }
            }
            return { ...prev, canvasIntent: event.data.intent };
        }
        case "segment_parsed": {
            return {
                ...prev,
                segments: event.data.segmentsMeta ?? [],
                translationProgress: {
                    done: 0,
                    total: event.data.total ?? 0,
                    percent: 0,
                },
                draftSegments: {},
                translationError: null,
            };
        }
        case "segment_translated": {
            const segmentCount = prev.translationProgress?.total || prev.segments.length;
            if (segmentCount > LARGE_TRANSLATION_SEGMENT_THRESHOLD) {
                // Large translations already publish authoritative
                // draft_segments.json checkpoints after each batch. Avoid cloning
                // an ever-growing segment map for every individual segment.
                return prev;
            }
            const seg: TranslationSegmentEvent = {
                id: event.data.id,
                order: event.data.order,
                target: event.data.target,
                batchId: event.data.batchId,
            };
            return {
                ...prev,
                draftSegments: { ...prev.draftSegments, [seg.id]: seg },
            };
        }
        case "translation_progress": {
            const nextProgress = normalizeTranslationProgress(event.data);
            if (!nextProgress) return prev;
            if (
                nextProgress.total > LARGE_TRANSLATION_SEGMENT_THRESHOLD
                && nextProgress.done < nextProgress.total
                && prev.translationProgress?.percent === nextProgress.percent
            ) {
                return prev;
            }
            if (!prev.hasStructuredProcessingStage) {
                return {
                    ...prev,
                    translationProgress: nextProgress,
                    currentStage: {
                        stage: "translation",
                        status: "running",
                        ...(typeof nextProgress.done === "number" ? { done: nextProgress.done } : {}),
                        ...(typeof nextProgress.total === "number" ? { total: nextProgress.total } : {}),
                        ts: Date.now(),
                    },
                };
            }
            return { ...prev, translationProgress: nextProgress };
        }
        case "translation_failed": {
            const nextState: AgentStreamState = {
                ...prev,
                translationError: {
                    reason: event.data.reason ?? "Translation failed",
                    failedSegmentIds: event.data.failedSegmentIds ?? [],
                },
            };
            if (!prev.hasStructuredProcessingStage) {
                nextState.currentStage = {
                    stage: "translation",
                    status: "error",
                    ts: Date.now(),
                };
            }
            return nextState;
        }
        case "intent_classification_failed": {
            return {
                ...prev,
                error: event.data?.message ?? "Intent classification failed",
                isStreaming: false,
                agentStatus: "error",
                currentStage: prev.hasStructuredProcessingStage
                    ? prev.currentStage
                    : {
                        stage: "intent_classifying",
                        status: "error",
                        ts: Date.now(),
                    },
            };
        }
        case "content_chunk": {
            const newChunks = [...prev.draftChunks, event.data.text];
            return { ...prev, draftChunks: newChunks, draft: newChunks.join("") };
        }
        // Snapshot replaces draft entirely (used by translate_document for batch progress)
        case "draft_snapshot": {
            return { ...prev, draft: event.data.text, draftChunks: [event.data.text] };
        }
        case "reply_chunk": {
            const newChunks = [...prev.replyChunks, event.data.text];
            const fullReply = newChunks.join("");

            // --- Streaming JSON parser for oa_options blocks ---
            const markerMatch = fullReply.match(OA_OPTIONS_MARKER_REGEX);
            const markerIdx = markerMatch?.index ?? -1;

            if (markerIdx < 0) {
                // No marker — normal reply
                return { ...prev, replyChunks: newChunks, directReply: fullReply, visibleReply: fullReply };
            }

            // Marker found: strip from visible reply
            const beforeBlock = fullReply.substring(0, markerIdx).trimEnd();

            // Check if the closing ``` exists (block is complete)
            const blockMatch = fullReply.match(OA_OPTIONS_BLOCK_REGEX);

            if (blockMatch && blockMatch.index !== undefined) {
                // Block complete — parse JSON
                const blockEnd = blockMatch.index + blockMatch[0].length;
                const afterBlock = fullReply.substring(blockEnd);
                const visibleReply = (beforeBlock + afterBlock).trimEnd();

                const parsed = parseOaOptionsJson(blockMatch[1] ?? "");
                if (parsed) {
                    return {
                        ...prev,
                        replyChunks: newChunks,
                        directReply: fullReply,
                        visibleReply,
                        oaOptions: parsed,
                        oaOptionsLoading: false,
                    };
                }

                // Block closed but JSON invalid — show raw text
                return { ...prev, replyChunks: newChunks, directReply: fullReply, visibleReply };
            }

            // Block started but not yet closed — show skeleton
            return {
                ...prev,
                replyChunks: newChunks,
                directReply: fullReply,
                visibleReply: beforeBlock,
                oaOptionsLoading: true,
            };
        }
        case "oa_options": {
            return { ...prev, oaOptions: event.data, oaOptionsLoading: false };
        }
        case "canvas_artifact_chunk": {
            const artifactId = String(event.data?.artifactId || "").trim();
            if (!artifactId) return prev;
            const rawPayload = prev.vfsFiles["canvas_artifacts.json"];
            let payload: any = { intent: "oa_drafting", artifacts: [] };
            try {
                const parsed = rawPayload ? JSON.parse(rawPayload) : null;
                if (parsed && typeof parsed === "object" && Array.isArray(parsed.artifacts)) payload = parsed;
            } catch {
                // Continue with a clean streaming payload; the final VFS snapshot remains authoritative.
            }
            const artifacts = [...payload.artifacts];
            const index = artifacts.findIndex((artifact: any) => String(artifact?.id || "") === artifactId);
            const current = index >= 0 ? artifacts[index] : null;
            const text = String(event.data?.text || "");
            const nextArtifact = {
                ...(current || {}),
                id: artifactId,
                title: String(event.data?.title || current?.title || "生成中的文书"),
                kind: String(event.data?.kind || current?.kind || "document"),
                content: event.data?.reset ? text : `${String(current?.content || "")}${text}`,
                status: "streaming",
                progressLabel: "正在生成正文...",
            };
            if (index >= 0) artifacts[index] = nextArtifact;
            else artifacts.push(nextArtifact);
            return {
                ...prev,
                canvasIntent: "oa_drafting",
                vfsFiles: {
                    ...prev.vfsFiles,
                    "canvas_artifacts.json": JSON.stringify({ ...payload, intent: "oa_drafting", artifacts }),
                },
            };
        }
        case "canvas_paragraph_revision": {
            const revisedText = typeof event.data?.revisedText === "string" ? event.data.revisedText.trim() : "";
            if (!revisedText) return prev;
            const context = normalizeCanvasParagraphContext(event.data?.context);
            return {
                ...prev,
                canvasParagraphRevision: {
                    revisedText,
                    rationale: typeof event.data?.rationale === "string" ? event.data.rationale.trim() : "",
                    ...(context ? { context } : {}),
                },
            };
        }
        case "done": {
            const terminalTaskStatus = event.data?.taskStatus || prev.taskStatus;
            const taskContinues = ["queued", "running", "retryable"].includes(String(terminalTaskStatus || ""));
            if (taskContinues) {
                const resumedProcessingEvents = prev.processingEvents.map(stage =>
                    stage.status === "error" ? { ...stage, status: "running" as const, ts: Date.now() } : stage
                );
                const resumedCurrentStage = prev.currentStage?.status === "error"
                    ? { ...prev.currentStage, status: "running" as const, ts: Date.now() }
                    : prev.currentStage;
                const retryingAfterError = resumedProcessingEvents !== prev.processingEvents
                    && prev.processingEvents.some(stage => stage.status === "error");
                return {
                    ...prev,
                    taskId: event.data?.taskId || prev.taskId,
                    taskStatus: terminalTaskStatus,
                    isStreaming: true,
                    agentStatus: "supervisor",
                    error: null,
                    translationError: null,
                    oaOptionsLoading: false,
                    processingEvents: resumedProcessingEvents,
                    currentStage: resumedCurrentStage,
                    ...(retryingAfterError ? {
                        replyChunks: [],
                        directReply: "",
                        visibleReply: RETRY_VISIBLE_MESSAGE,
                    } : {}),
                };
            }
            const terminalFailed = ["failed", "cancelled"].includes(String(terminalTaskStatus || ""));
            const canMarkStagesDone = !["awaiting_input", "failed", "review_required", "cancelled"].includes(String(terminalTaskStatus || ""));
            const finalProcessingEvents = prev.processingEvents.map(e =>
                e.status !== "running"
                    ? e
                    : terminalFailed
                        ? { ...e, status: "error" as const }
                        : canMarkStagesDone
                            ? { ...e, status: "done" as const }
                            : e
            );
            const finalCurrentStage = prev.currentStage?.status === "running"
                ? terminalFailed
                    ? { ...prev.currentStage, status: "error" as const, ts: Date.now() }
                    : canMarkStagesDone
                        ? { ...prev.currentStage, status: "done" as const, ts: Date.now() }
                        : prev.currentStage
                : prev.currentStage;
            const terminalSucceeded = ["success", "degraded", "review_required"].includes(String(terminalTaskStatus || ""));
            const failed = terminalFailed
                || (!terminalTaskStatus && prev.agentStatus === "error");
            return {
                ...prev,
                taskId: event.data?.taskId || prev.taskId,
                taskStatus: terminalTaskStatus || (prev.taskId ? "success" : prev.taskStatus),
                isStreaming: false,
                agentStatus: failed ? "error" : "done",
                oaOptionsLoading: false,
                currentStage: finalCurrentStage,
                error: terminalSucceeded ? null : prev.error,
                translationError: terminalSucceeded ? null : prev.translationError,
                processingEvents: finalProcessingEvents.length > 0 
                    ? finalProcessingEvents 
                    : (finalCurrentStage ? upsertProcessingEvent(prev.processingEvents, finalCurrentStage) : prev.processingEvents),
            };
        }
        default:
            return prev;
    }
}

function upsertProcessingEvent(events: ProcessingStageEvent[], next: ProcessingStageEvent): ProcessingStageEvent[] {
    const index = events.findIndex((event) => event.stage === next.stage);
    if (index < 0) return [...events, next];
    const updated = [...events];
    updated[index] = { ...updated[index], ...next };
    return updated;
}

function toProcessingStageCode(value: unknown): ProcessingStageCode | null {
    switch (String(value || "")) {
        case "intent_classifying":
        case "file_parsing":
        case "business_processing":
        case "translation":
        case "oa_planning":
        case "reply_generation":
            return String(value) as ProcessingStageCode;
        default:
            return null;
    }
}

function toProcessingStageStatus(value: unknown): ProcessingStageEvent["status"] {
    return value === "done" || value === "error" ? value : "running";
}

function stageFromToolName(toolName: string): ProcessingStageCode | null {
    if (toolName === "translate_document") return "translation";
    if (toolName === "draft_oa_reply") return "oa_planning";
    return null;
}

function stageFromCanvasIntent(intent: string): ProcessingStageCode | null {
    const normalized = String(intent || "").trim().toLowerCase();
    if (normalized.includes("translat")) return "translation";
    if (normalized.includes("oa")) return "oa_planning";
    return null;
}

function upsertById<T extends { id?: string }>(arr: T[], item: T, eventId?: string): T[] {
    // If no ID is provided, just append (fallback)
    if (!eventId) return [...arr, item];
    const index = arr.findIndex(e => e.id === eventId);
    if (index < 0) return [...arr, item];
    const newArr = [...arr];
    newArr[index] = item;
    return newArr;
}
