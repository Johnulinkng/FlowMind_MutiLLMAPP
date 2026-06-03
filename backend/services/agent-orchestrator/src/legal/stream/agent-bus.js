"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentBus = void 0;
exports.createBus = createBus;
exports.getBus = getBus;
exports.destroyBus = destroyBus;
const node_events_1 = require("node:events");
/**
 * AgentBus - per-session event bus for streaming agent events to SSE clients.
 *
 * One AgentBus instance is created per user chat session (keyed by threadId).
 * The SSE controller subscribes to it and forwards events to the HTTP response stream.
 * All agents emit onto the bus via the global registry.
 */
class AgentBus extends node_events_1.EventEmitter {
    threadId;
    constructor(threadId) {
        super();
        this.threadId = threadId;
    }
    emit_status(agent, status, message) {
        this.emit("event", {
            type: "agent_status",
            data: { agent, status, message, ts: Date.now() },
        });
    }
    emit_tool(toolName, status, query, latencyMs) {
        this.emit("event", {
            type: "tool_execution",
            data: { tool_name: toolName, status, query, latency_ms: latencyMs, ts: Date.now() },
        });
    }
    emit_vfs(path, content) {
        this.emit("event", {
            type: "vfs_update",
            data: { path, content, ts: Date.now() },
        });
    }
    emit_chunk(text) {
        this.emit("event", {
            type: "content_chunk",
            data: { text, ts: Date.now() },
        });
    }
    /** Replace the entire draft content at once (used by translate_document for batch progress) */
    emit_draft_snapshot(text) {
        this.emit("event", {
            type: "draft_snapshot",
            data: { text, ts: Date.now() },
        });
    }
    emit_reply_chunk(text) {
        this.emit("event", {
            type: "reply_chunk",
            data: { text, ts: Date.now() },
        });
    }
    emit_done() {
        this.emit("event", { type: "done", data: { ts: Date.now() } });
        this.removeAllListeners();
    }
    /** Signal to the frontend that this response will produce a canvas artifact */
    emit_canvas_intent(intent) {
        this.emit("event", {
            type: "canvas_intent",
            data: { intent, ts: Date.now() },
        });
    }
    emit_segment_parsed(total, segmentsMeta) {
        this.emit("event", {
            type: "segment_parsed",
            data: { total, segmentsMeta, ts: Date.now() },
        });
    }
    emit_segment_translated(segment) {
        this.emit("event", {
            type: "segment_translated",
            data: { ...segment, ts: Date.now() },
        });
    }
    emit_translation_progress(progress) {
        this.emit("event", {
            type: "translation_progress",
            data: { ...progress, ts: Date.now() },
        });
    }
    emit_translation_failed(reason, failedSegmentIds) {
        this.emit("event", {
            type: "translation_failed",
            data: { reason, failedSegmentIds, ts: Date.now() },
        });
    }
}
exports.AgentBus = AgentBus;
/**
 * Global registry of active AgentBus instances, keyed by threadId.
 * Short lived: created on SSE open, destroyed on done/disconnect.
 */
const busRegistry = new Map();
function createBus(threadId) {
    const bus = new AgentBus(threadId);
    busRegistry.set(threadId, bus);
    return bus;
}
function getBus(threadId) {
    return busRegistry.get(threadId);
}
function destroyBus(threadId) {
    busRegistry.get(threadId)?.removeAllListeners();
    busRegistry.delete(threadId);
}
