import { EventEmitter } from "node:events";
import type { JsonPatchOperation, TranslationProgressEvent, TranslationReconciliationReport, TranslationSegmentEvent, TranslationSegmentMeta } from "@flowmind/contracts";

/**
 * AgentBus - per-session event bus for streaming agent events to SSE clients.
 *
 * One AgentBus instance is created per user chat session (keyed by threadId).
 * The SSE controller subscribes to it and forwards events to the HTTP response stream.
 * All agents emit onto the bus via the global registry.
 */
export class AgentBus extends EventEmitter {
    constructor(public readonly threadId: string) {
        super();
    }

    emit_status(agent: string, status: string, message: string, metadata: Record<string, unknown> = {}) {
        this.emit("event", {
            type: "agent_status",
            data: { agent, status, message, ...metadata, ts: Date.now() },
        });
    }

    emit_tool(toolName: string, status: "running" | "success" | "error", query?: string, latencyMs?: number) {
        this.emit("event", {
            type: "tool_execution",
            data: { tool_name: toolName, status, query, latency_ms: latencyMs, ts: Date.now() },
        });
    }

    emit_vfs(path: string, content: string, metadata: Record<string, unknown> = {}) {
        this.emit("event", {
            type: "vfs_update",
            data: { path, content, ...metadata, ts: Date.now() },
        });
    }

    emit_vfs_patch(path: string, baseRevision: number, revision: number, operations: JsonPatchOperation[]) {
        this.emit("event", {
            type: "vfs_patch",
            data: { path, baseRevision, revision, operations, ts: Date.now() },
        });
    }

    emit_chunk(text: string) {
        this.emit("event", {
            type: "content_chunk",
            data: { text, ts: Date.now() },
        });
    }

    /** Replace the entire draft content at once (used by translate_document for batch progress) */
    emit_draft_snapshot(text: string) {
        this.emit("event", {
            type: "draft_snapshot",
            data: { text, ts: Date.now() },
        });
    }

    emit_reply_chunk(text: string) {
        this.emit("event", {
            type: "reply_chunk",
            data: { text, ts: Date.now() },
        });
    }

    emit_oa_options(payload: { question: string; options: any[] }) {
        this.emit("event", {
            type: "oa_options",
            data: { ...payload, ts: Date.now() },
        });
    }

    emit_canvas_paragraph_revision(payload: {
        revisedText: string;
        rationale: string;
        context?: Record<string, unknown>;
    }) {
        this.emit("event", {
            type: "canvas_paragraph_revision",
            data: { ...payload, ts: Date.now() },
        });
    }

    emit_canvas_artifact_chunk(payload: { artifactId: string; title: string; kind: string; text: string; reset?: boolean }) {
        this.emit("event", {
            type: "canvas_artifact_chunk",
            data: { ...payload, ts: Date.now() },
        });
    }

    emit_done() {
        this.emit("event", { type: "done", data: { ts: Date.now() } });
        this.removeAllListeners();
    }

    /** Signal to the frontend that this response will produce a canvas artifact */
    emit_canvas_intent(intent: string) {
        this.emit("event", {
            type: "canvas_intent",
            data: { intent, ts: Date.now() },
        });
    }

    emit_segment_parsed(total: number, segmentsMeta: TranslationSegmentMeta[]) {
        this.emit("event", {
            type: "segment_parsed",
            data: { total, segmentsMeta, ts: Date.now() },
        });
    }

    emit_segment_translated(segment: TranslationSegmentEvent) {
        this.emit("event", {
            type: "segment_translated",
            data: { ...segment, ts: Date.now() },
        });
    }

    emit_translation_progress(progress: TranslationProgressEvent) {
        this.emit("event", {
            type: "translation_progress",
            data: { ...progress, ts: Date.now() },
        });
    }

    emit_translation_failed(reason: string, failedSegmentIds: string[]) {
        this.emit("event", {
            type: "translation_failed",
            data: { reason, failedSegmentIds, ts: Date.now() },
        });
    }

    emit_translation_reconciliation(report: TranslationReconciliationReport) {
        this.emit("event", {
            type: "translation_reconciliation",
            data: { ...report, cancelled: report.status === "cancelled", ts: Date.now() },
        });
    }

    emit_translation_prompt_audit(detail: Record<string, unknown>) {
        this.emit("event", {
            type: "translation_prompt_audit",
            data: { ...detail, ts: Date.now() },
        });
    }

    emit_workflow_stage(stage: string, status: "running" | "success" | "degraded" | "failed" | "review_required", detail?: Record<string, unknown>) {
        this.emit("event", {
            type: "workflow_stage",
            data: { stage, status, detail: detail || {}, ts: Date.now() },
        });
    }

    emit_task_outcome(status: "success" | "degraded" | "review_required", detail?: Record<string, unknown>) {
        this.emit("event", {
            type: "task_outcome",
            data: { status, ...(detail || {}), ts: Date.now() },
        });
    }

    emit_runtime_audit(detail: Record<string, unknown>) {
        this.emit("event", {
            type: "runtime_audit",
            data: { ...detail, ts: Date.now() },
        });
    }
}

/**
 * Global registry of active AgentBus instances, keyed by threadId.
 * Short lived: created on SSE open, destroyed on done/disconnect.
 */
const busRegistry = new Map<string, AgentBus>();

export function createBus(threadId: string): AgentBus {
    const bus = new AgentBus(threadId);
    busRegistry.set(threadId, bus);
    return bus;
}

export function getBus(threadId: string): AgentBus | undefined {
    return busRegistry.get(threadId);
}

export function destroyBus(threadId: string): void {
    busRegistry.get(threadId)?.removeAllListeners();
    busRegistry.delete(threadId);
}
