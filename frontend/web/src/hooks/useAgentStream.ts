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
    directReply: string;                   // raw inline reply (includes oa_options JSON for persistence)
    visibleReply: string;                  // cleaned reply for display (oa_options block stripped)
    isStreaming: boolean;
    sessionId: string | null;
    error: string | null;
    /** Set when backend signals a canvas artifact is being produced */
    canvasIntent: string | null;
    segments: TranslationSegmentMeta[];
    draftSegments: Record<string, TranslationSegmentEvent>;
    translationProgress: TranslationProgressEvent | null;
    translationError: { reason: string; failedSegmentIds: string[] } | null;
    /** OA interactive strategy options from the LLM */
    oaOptions: OaOptionsEvent | null;
    /** True while streaming is collecting an oa_options JSON block */
    oaOptionsLoading: boolean;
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
    visibleReply: "",
    isStreaming: false,
    sessionId: null,
    error: null,
    canvasIntent: null,
    segments: [],
    draftSegments: {},
    translationProgress: null,
    translationError: null,
    oaOptions: null,
    oaOptionsLoading: false,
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

        setState({ ...INITIAL_STATE, isStreaming: true, agentStatus: "supervisor", sessionId: sessionId || null });

        const qs = new URLSearchParams();
        qs.set("q", query);
        if (sessionId) qs.set("sessionId", sessionId);
        if (caseId) qs.set("caseId", caseId);
        const url = `/api/v1/legal/stream?${qs.toString()}`;

        const MAX_RETRIES = 2;
        let lastError: any = null;

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            if (controller.signal.aborted) {
                console.log(`[SSE-DEBUG] signal already aborted before attempt ${attempt}, bailing`);
                return;
            }

            // Delay before retry (not on first attempt)
            if (attempt > 0) {
                console.log(`[SSE-DEBUG] waiting 1500ms before retry attempt ${attempt + 1}`);
                await new Promise(r => setTimeout(r, 1500));
                if (controller.signal.aborted) {
                    console.log(`[SSE-DEBUG] signal aborted during retry wait, bailing`);
                    return;
                }
            }

            try {
                console.log(`[SSE-DEBUG] fetch() starting attempt ${attempt + 1}/${MAX_RETRIES + 1}, aborted=${controller.signal.aborted}`);
                const response = await fetch(url, {
                    method: "GET",
                    headers: { Accept: "text/event-stream" },
                    credentials: "include",
                    signal: controller.signal,
                    cache: "no-store",
                });

                if (response.status === 401) {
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

                // Stream completed successfully — no retry needed
                abortRef.current = null;
                return;
            } catch (err: any) {
                console.log(`[SSE-DEBUG] catch: name=${err.name}, message=${err.message}, attempt=${attempt + 1}/${MAX_RETRIES + 1}`);
                if (err.name === "AbortError") return;
                lastError = err;
                // Only retry on network-level failures (not HTTP errors from the server)
                const isNetworkError = !err.message?.startsWith("Stream failed:");
                if (!isNetworkError || attempt >= MAX_RETRIES) {
                    setState(prev => ({ ...prev, error: err.message, isStreaming: false, agentStatus: "error" }));
                    return;
                }
                // Will retry on next loop iteration
                console.warn(`[SSE] Connection failed (attempt ${attempt + 1}/${MAX_RETRIES + 1}), retrying...`, err.message);
            }
        }

        // Exhausted retries
        if (lastError) {
            setState(prev => ({ ...prev, error: lastError.message, isStreaming: false, agentStatus: "error" }));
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

    return { state, run, abort, reset };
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
        case "intent_classification_failed": {
            return {
                ...prev,
                error: event.data?.message ?? "Intent classification failed",
                isStreaming: false,
                agentStatus: "error",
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
            const OA_MARKER = "```json:oa_options";
            const markerIdx = fullReply.indexOf(OA_MARKER);

            if (markerIdx < 0) {
                // No marker — normal reply
                return { ...prev, replyChunks: newChunks, directReply: fullReply, visibleReply: fullReply };
            }

            // Marker found: strip from visible reply
            const beforeBlock = fullReply.substring(0, markerIdx).trimEnd();

            // Check if the closing ``` exists (block is complete)
            const blockRegex = /```json:oa_options\s*\n([\s\S]*?)\n\s*```/;
            const blockMatch = fullReply.match(blockRegex);

            if (blockMatch && blockMatch.index !== undefined) {
                // Block complete — parse JSON
                const blockEnd = blockMatch.index + blockMatch[0].length;
                const afterBlock = fullReply.substring(blockEnd);
                const visibleReply = (beforeBlock + afterBlock).trimEnd();

                try {
                    const parsed = JSON.parse(blockMatch[1] ?? "");
                    if (parsed.question && Array.isArray(parsed.options)) {
                        return {
                            ...prev,
                            replyChunks: newChunks,
                            directReply: fullReply,
                            visibleReply,
                            oaOptions: parsed,
                            oaOptionsLoading: false,
                        };
                    }
                } catch { /* JSON malformed, keep collecting */ }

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
            return { ...prev, oaOptions: event.data };
        }
        case "done": {
            return {
                ...prev,
                isStreaming: false,
                agentStatus: prev.agentStatus === "error" ? "error" : "done",
                oaOptionsLoading: false,
            };
        }
        default:
            return prev;
    }
}
