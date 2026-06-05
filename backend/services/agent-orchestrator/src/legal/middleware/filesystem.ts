import { EventEmitter } from "node:events";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Middleware, AgentContext } from "./index";
import { getBus } from "../stream/agent-bus";

export class VirtualFileSystem {
    private filesByThread: Map<string, Map<string, string>> = new Map();
    private readonly threadScope = new AsyncLocalStorage<string>();
    private emitter?: EventEmitter;
    private threadId?: string;

    /**
     * Attach an AgentBus threadId so file writes push vfs_update SSE events.
     */
    attachThread(threadId: string) {
        this.threadId = threadId;
        this.emitter = getBus(threadId);
        this.filesForThread(threadId);
    }

    runWithThread<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
        this.attachThread(threadId);
        return this.threadScope.run(threadId, fn);
    }

    read(path: string): string | null {
        return this.filesForCurrentThread().get(path) ?? null;
    }

    writeSilent(path: string, content: string): void {
        const threadId = this.currentThreadId();
        this.filesForThread(threadId).set(path, content);
    }

    write(path: string, content: string): void {
        const threadId = this.currentThreadId();
        this.filesForThread(threadId).set(path, content);
        // Emit SSE event so frontend panels update in real-time
        if (threadId) {
            getBus(threadId)?.emit_vfs(path, content);
        }
    }

    clear(threadId?: string): void {
        const targetThread = threadId ?? this.currentThreadId();
        if (targetThread) {
            this.filesByThread.delete(targetThread);
            return;
        }
        this.filesByThread.clear();
    }

    list(): string[] {
        return Array.from(this.filesForCurrentThread().keys());
    }

    private currentThreadId(): string {
        return this.threadScope.getStore() ?? this.threadId ?? "default";
    }

    private filesForCurrentThread(): Map<string, string> {
        return this.filesForThread(this.currentThreadId());
    }

    private filesForThread(threadId: string): Map<string, string> {
        let files = this.filesByThread.get(threadId);
        if (!files) {
            files = new Map();
            this.filesByThread.set(threadId, files);
        }
        return files;
    }
}

export const globalVFS = new VirtualFileSystem();

export class FilesystemMiddleware implements Middleware {
    name = "FilesystemMiddleware";

    async preProcess(context: AgentContext, input: any) {
        // Attach the thread so VFS writes emit SSE events
        globalVFS.attachThread(context.threadId);
        if (!input || typeof input !== "object" || Array.isArray(input)) {
            return input;
        }
        return {
            ...input,
            __vfs: globalVFS,
        };
    }
}
