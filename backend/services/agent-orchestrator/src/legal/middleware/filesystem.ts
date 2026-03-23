import { EventEmitter } from "node:events";
import type { Middleware, AgentContext } from "./index";
import { getBus } from "../stream/agent-bus";

export class VirtualFileSystem {
    private files: Map<string, string> = new Map();
    private emitter?: EventEmitter;
    private threadId?: string;

    /**
     * Attach an AgentBus threadId so file writes push vfs_update SSE events.
     */
    attachThread(threadId: string) {
        this.threadId = threadId;
        this.emitter = getBus(threadId);
    }

    read(path: string): string | null {
        return this.files.get(path) ?? null;
    }

    write(path: string, content: string): void {
        this.files.set(path, content);
        // Emit SSE event so frontend panels update in real-time
        if (this.threadId) {
            getBus(this.threadId)?.emit_vfs(path, content);
        }
    }

    list(): string[] {
        return Array.from(this.files.keys());
    }
}

export const globalVFS = new VirtualFileSystem();

export class FilesystemMiddleware implements Middleware {
    name = "FilesystemMiddleware";

    async preProcess(context: AgentContext, input: any) {
        // Attach the thread so VFS writes emit SSE events
        globalVFS.attachThread(context.threadId);
        return {
            ...input,
            __vfs: globalVFS,
        };
    }
}
