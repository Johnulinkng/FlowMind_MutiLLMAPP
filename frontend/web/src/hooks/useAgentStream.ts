"use client";

import { useCallback, useRef, useState } from "react";

export interface TranslationSegmentMeta {
    id: string;
    order: number;
    type: "heading" | "paragraph" | "list_item" | "table_row";
    source?: string;
}

export interface TranslationSegmentEvent {
    id: string;
    order: number;
    target: string;
    batchId: string;
}

export interface TranslationProgressEvent {
    done: number;
    total: number;
    percent: number;
}

export type AgentStatus = "idle" | "supervisor" | "researcher" | "drafter" | "assistant" | "done" | "error";

export interface ToolEvent {
    tool_name: string;
    status: "running" | "success" | "error";
    query?: string;
    latency_ms?: number;
    ts: number;
}

export interface AgentStatusEvent {
    agent: string;
    status: string;
    message: string;
    ts: number;
}

export interface VfsFile {
    path: string;
    content: string;
}

export interface AgentStreamState {
    agentStatus: AgentStatus;
    statusEvents: AgentStatusEvent[];
    toolEvents: ToolEvent[];
    vfsFiles: Record<string, string>;     // path -> content
    draftChunks: string[];
    draft: string;                         // full draft assembled from chunks
    replyChunks: string[];
    directReply: string;                   // inline reply for casual chat
    isStreaming: boolean;
    sessionId: string | null;
    error: string | null;
    /** Set when backend signals a canvas artifact is being produced */
    canvasIntent: string | null;
    segments: TranslationSegmentMeta[];
    draftSegments: Record<string, TranslationSegmentEvent>;
    translationProgress: TranslationProgressEvent | null;
    translationError: { reason: string; failedSegmentIds: string[] } | null;
}

const INITIAL_STATE: AgentStreamState = {
    agentStatus: "idle",
    statusEvents: [],
    toolEvents: [],
    vfsFiles: {},
    draftChunks: [],
    draft: "",
    replyChunks: [],
    directReply: "",
    isStreaming: false,
    sessionId: null,
    error: null,
    canvasIntent: null,
    segments: [],
    draftSegments: {},
    translationProgress: null,
    translationError: null,
};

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

    const run = useCallback(async (query: string, sessionId?: string, caseId?: string) => {
        // Abort any existing stream
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setState({ ...INITIAL_STATE, isStreaming: true, agentStatus: "supervisor", sessionId: sessionId || null });

        let url = `/api/v1/legal/stream?q=${encodeURIComponent(query)}`;
        if (sessionId) {
            url += `&sessionId=${encodeURIComponent(sessionId)}`;
        }
        if (caseId) {
            url += `&caseId=${encodeURIComponent(caseId)}`;
        }

        try {
            const response = await fetch(url, {
                method: "GET",
                headers: { Accept: "text/event-stream" },
                credentials: "include",   // send session cookie so gateway auth passes
                signal: controller.signal,
                cache: "no-store",
            });

            if (response.status === 401) {
                // Session expired or cookie not yet propagated — redirect to login
                if (typeof window !== "undefined") window.location.href = "/login";
                return;
            }

            if (!response.ok || !response.body) {
                const text = await response.text().catch(() => "");
                throw new Error(`Stream failed: ${response.status}${text ? ` — ${text}` : ""}`);
            }

            const headerSessionId = response.headers.get("x-session-id");
            if (headerSessionId) {
                setState(prev => ({ ...prev, sessionId: headerSessionId }));
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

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

                    setState(prev => applyEvent(prev, event));
                }
            }
        } catch (err: any) {
            if (err.name === "AbortError") return;
            setState(prev => ({ ...prev, error: err.message, isStreaming: false, agentStatus: "error" }));
        }
    }, []);

    const runTranslationJob = useCallback(async (
        caseId: string,
        docId: string,
        options?: { sourceLang?: "auto" | "zh" | "en"; targetLang?: "zh" | "en" },
    ) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setState({
            ...INITIAL_STATE,
            isStreaming: true,
            agentStatus: "drafter",
            canvasIntent: "translation",
        });

        try {
            const createRes = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/translation-jobs`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                signal: controller.signal,
                body: JSON.stringify({
                    docId,
                    sourceLang: options?.sourceLang,
                    targetLang: options?.targetLang,
                }),
            });

            if (!createRes.ok) {
                const text = await createRes.text().catch(() => "");
                throw new Error(`Create translation job failed: ${createRes.status}${text ? ` — ${text}` : ""}`);
            }

            const payload = await createRes.json() as { jobId: string };
            if (!payload?.jobId) {
                throw new Error("Create translation job failed: missing jobId");
            }

            const streamRes = await fetch(
                `/api/v1/cases/${encodeURIComponent(caseId)}/translation-jobs/${encodeURIComponent(payload.jobId)}/stream`,
                {
                    method: "GET",
                    headers: { Accept: "text/event-stream" },
                    credentials: "include",
                    signal: controller.signal,
                    cache: "no-store",
                },
            );

            if (streamRes.status === 401) {
                if (typeof window !== "undefined") window.location.href = "/login";
                return;
            }

            if (!streamRes.ok || !streamRes.body) {
                const text = await streamRes.text().catch(() => "");
                throw new Error(`Translation stream failed: ${streamRes.status}${text ? ` — ${text}` : ""}`);
            }

            const reader = streamRes.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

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

                    setState(prev => applyEvent(prev, event));
                }
            }
        } catch (err: any) {
            if (err.name === "AbortError") return;
            setState(prev => ({ ...prev, error: err.message, isStreaming: false, agentStatus: "error" }));
        }
    }, []);

    const reset = useCallback(() => {
        abortRef.current?.abort();
        setState(INITIAL_STATE);
    }, []);

    const abort = useCallback(() => {
        abortRef.current?.abort();
        setState(prev => ({ ...prev, isStreaming: false, agentStatus: "idle" }));
    }, []);

    return { state, run, runTranslationJob, abort, reset };
}

function applyEvent(prev: AgentStreamState, event: { type: string; data: any }): AgentStreamState {
    switch (event.type) {
        case "agent_status": {
            const ev: AgentStatusEvent = event.data;
            const agentStatus: AgentStatus =
                ev.status === "error" ? "error" :
                    (ev.agent as AgentStatus) ?? prev.agentStatus;
            return {
                ...prev,
                agentStatus,
                statusEvents: [...prev.statusEvents, ev],
            };
        }
        case "session_created": {
            return {
                ...prev,
                sessionId: event.data.sessionId,
            };
        }
        case "tool_execution": {
            const ev: ToolEvent = event.data;
            return { ...prev, toolEvents: [...prev.toolEvents, ev] };
        }
        case "vfs_update": {
            return {
                ...prev,
                vfsFiles: { ...prev.vfsFiles, [event.data.path]: event.data.content },
            };
        }
        case "canvas_intent": {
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
            return { ...prev, translationProgress: event.data };
        }
        case "translation_failed": {
            return {
                ...prev,
                translationError: {
                    reason: event.data.reason ?? "Translation failed",
                    failedSegmentIds: event.data.failedSegmentIds ?? [],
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
            return { ...prev, replyChunks: newChunks, directReply: newChunks.join("") };
        }
        case "done": {
            return { ...prev, isStreaming: false, agentStatus: "done" };
        }
        default:
            return prev;
    }
}
