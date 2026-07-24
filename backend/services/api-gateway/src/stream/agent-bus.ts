import { EventEmitter } from "node:events";

/**
 * AgentBus - per-session SSE event bus.
 * Copied into api-gateway/src so TypeScript can resolve it without cross-service imports.
 * The agent-orchestrator modules import from their own copy in legal/stream/agent-bus.ts.
 */
export class AgentBus extends EventEmitter {
    public readonly eventCache: any[] = [];
    private eventCounter = 0;

    constructor(public readonly threadId: string) {
        super();
        this.on("event", (event) => {
            if (!event.id) {
                event.id = `${this.threadId}_${this.eventCounter++}`;
            }
            this.cacheForReplay(event);
        });
    }

    private cacheForReplay(event: any) {
        // Per-segment events and prompt audits remain live on the EventEmitter,
        // but replaying all of them makes a large translation start visually at
        // zero and can resend hundreds of megabytes of obsolete VFS snapshots.
        // The latest draft_segments.json plus translation_progress is the
        // authoritative compact recovery state.
        if (event.type === "segment_translated" || event.type === "translation_prompt_audit" || event.type === "vfs_patch") return;

        const replacementKey = (() => {
            if (event.type === "vfs_update") return `vfs:${String(event.data?.path || "")}`;
            if (event.type === "task_checkpoint") return `checkpoint:${String(event.data?.path || "")}`;
            if (event.type === "processing_stage") return `processing:${String(event.data?.stage || "")}`;
            if (event.type === "workflow_stage") return `workflow:${String(event.data?.stage || "")}`;
            if (["task_snapshot", "segment_parsed", "translation_progress", "draft_snapshot", "runtime_audit"].includes(event.type)) {
                return event.type;
            }
            return "";
        })();

        if (replacementKey) {
            const previousIndex = this.eventCache.findIndex((cached) => cached.__replayKey === replacementKey);
            if (previousIndex >= 0) this.eventCache.splice(previousIndex, 1);
            Object.defineProperty(event, "__replayKey", {
                value: replacementKey,
                enumerable: false,
                configurable: true,
            });
        }
        this.eventCache.push(event);
    }

    emit_status(agent: string, status: string, message: string) {
        this.emit("event", {
            type: "agent_status",
            data: { agent, status, message, ts: Date.now() },
        });
    }

    emit_tool(toolName: string, status: "running" | "success" | "error", query?: string, latencyMs?: number) {
        this.emit("event", {
            type: "tool_execution",
            data: { tool_name: toolName, status, query, latency_ms: latencyMs, ts: Date.now() },
        });
    }

    emit_vfs(path: string, content: string) {
        this.emit("event", {
            type: "vfs_update",
            data: { path, content, ts: Date.now() },
        });
    }

    emit_chunk(text: string) {
        this.emit("event", {
            type: "content_chunk",
            data: { text, ts: Date.now() },
        });
    }

    emit_done() {
        this.emit("event", { type: "done", data: { ts: Date.now() } });
        this.removeAllListeners();
    }
}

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
