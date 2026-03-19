import type { Middleware, AgentContext } from "./index";

export class VirtualFileSystem {
    private files: Map<string, string> = new Map();

    read(path: string): string | null {
        return this.files.get(path) ?? null;
    }

    write(path: string, content: string): void {
        this.files.set(path, content);
    }

    list(): string[] {
        return Array.from(this.files.keys());
    }
}

export const globalVFS = new VirtualFileSystem();

export class FilesystemMiddleware implements Middleware {
    name = "FilesystemMiddleware";

    async preProcess(context: AgentContext, input: any) {
        // Inject the VFS state or helpers into the input if needed.
        return {
            ...input,
            __vfs: globalVFS
        };
    }
}
