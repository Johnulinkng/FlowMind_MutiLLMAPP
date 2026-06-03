"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FilesystemMiddleware = exports.globalVFS = exports.VirtualFileSystem = void 0;
const node_async_hooks_1 = require("node:async_hooks");
const agent_bus_1 = require("../stream/agent-bus");
class VirtualFileSystem {
    filesByThread = new Map();
    threadScope = new node_async_hooks_1.AsyncLocalStorage();
    emitter;
    threadId;
    /**
     * Attach an AgentBus threadId so file writes push vfs_update SSE events.
     */
    attachThread(threadId) {
        this.threadId = threadId;
        this.emitter = (0, agent_bus_1.getBus)(threadId);
        this.filesForThread(threadId);
    }
    runWithThread(threadId, fn) {
        this.attachThread(threadId);
        return this.threadScope.run(threadId, fn);
    }
    read(path) {
        return this.filesForCurrentThread().get(path) ?? null;
    }
    write(path, content) {
        const threadId = this.currentThreadId();
        this.filesForThread(threadId).set(path, content);
        // Emit SSE event so frontend panels update in real-time
        if (threadId) {
            (0, agent_bus_1.getBus)(threadId)?.emit_vfs(path, content);
        }
    }
    clear(threadId) {
        const targetThread = threadId ?? this.currentThreadId();
        if (targetThread) {
            this.filesByThread.delete(targetThread);
            return;
        }
        this.filesByThread.clear();
    }
    list() {
        return Array.from(this.filesForCurrentThread().keys());
    }
    currentThreadId() {
        return this.threadScope.getStore() ?? this.threadId ?? "default";
    }
    filesForCurrentThread() {
        return this.filesForThread(this.currentThreadId());
    }
    filesForThread(threadId) {
        let files = this.filesByThread.get(threadId);
        if (!files) {
            files = new Map();
            this.filesByThread.set(threadId, files);
        }
        return files;
    }
}
exports.VirtualFileSystem = VirtualFileSystem;
exports.globalVFS = new VirtualFileSystem();
class FilesystemMiddleware {
    name = "FilesystemMiddleware";
    async preProcess(context, input) {
        // Attach the thread so VFS writes emit SSE events
        exports.globalVFS.attachThread(context.threadId);
        if (!input || typeof input !== "object" || Array.isArray(input)) {
            return input;
        }
        return {
            ...input,
            __vfs: exports.globalVFS,
        };
    }
}
exports.FilesystemMiddleware = FilesystemMiddleware;
