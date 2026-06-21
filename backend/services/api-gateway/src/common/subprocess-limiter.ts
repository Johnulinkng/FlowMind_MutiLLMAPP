import { Logger } from "@nestjs/common";

export class SubprocessLimiter {
    private activeCount: Record<string, number> = {};
    private queue: Record<string, (() => void)[]> = {};
    private readonly logger = new Logger("SubprocessLimiter");

    constructor(private readonly limits: Record<string, number>) {}

    async run<T>(command: string, fn: () => Promise<T>): Promise<T> {
        const key = this.getCommandKey(command);
        const limit = this.limits[key] ?? 4; // default limit is 4

        if (!this.activeCount[key]) {
            this.activeCount[key] = 0;
        }
        if (!this.queue[key]) {
            this.queue[key] = [];
        }

        if (this.activeCount[key]! >= limit) {
            this.logger.log(`Queueing command '${key}' (active: ${this.activeCount[key]}, limit: ${limit})`);
            await new Promise<void>(resolve => {
                this.queue[key]!.push(resolve);
            });
        }

        this.activeCount[key]!++;
        try {
            return await fn();
        } finally {
            this.activeCount[key]!--;
            const next = this.queue[key]!.shift();
            if (next) {
                next();
            }
        }
    }

    private getCommandKey(command: string): string {
        const base = command.split(/[\\/]/).pop() || command;
        return base.toLowerCase().replace(/\.exe$/i, "");
    }
}

// Global instance with recommended limits for a 512MB RAM container:
// - soffice / libreoffice: 1 (very heavy, 150M+ RAM, high CPU)
// - pdfseparate: 2 (high disk I/O and CPU)
// - pdftoppm: 2 (high CPU/RAM when rendering PDF pages to PNG)
export const globalSubprocessLimiter = new SubprocessLimiter({
    soffice: 1,
    libreoffice: 1,
    pdfseparate: 2,
    pdftoppm: 2,
});
