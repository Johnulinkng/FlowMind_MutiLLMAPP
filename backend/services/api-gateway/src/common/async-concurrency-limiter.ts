export interface ConcurrencyLimiterSnapshot {
    active: number;
    queued: number;
    limit: number;
}

type QueueEntry = {
    resolve: (waitMs: number) => void;
    queuedAt: number;
};

/**
 * Process-wide FIFO limiter for expensive remote operations.
 *
 * Individual document workers can still prepare pages concurrently, while
 * this limiter prevents two legal workflows from multiplying the same
 * provider concurrency limit independently.
 */
export class AsyncConcurrencyLimiter {
    private active = 0;
    private readonly queue: QueueEntry[] = [];

    constructor(private readonly limit: number) {
        if (!Number.isInteger(limit) || limit < 1) {
            throw new Error("Concurrency limit must be a positive integer");
        }
    }

    snapshot(): ConcurrencyLimiterSnapshot {
        return {
            active: this.active,
            queued: this.queue.length,
            limit: this.limit,
        };
    }

    async run<T>(
        work: () => Promise<T>,
        onAcquired?: (waitMs: number, snapshot: ConcurrencyLimiterSnapshot) => void,
    ): Promise<T> {
        const waitMs = await this.acquire();
        onAcquired?.(waitMs, this.snapshot());
        try {
            return await work();
        } finally {
            this.release();
        }
    }

    private acquire(): Promise<number> {
        if (this.active < this.limit) {
            this.active += 1;
            return Promise.resolve(0);
        }
        return new Promise(resolve => {
            this.queue.push({ resolve, queuedAt: Date.now() });
        });
    }

    private release(): void {
        const next = this.queue.shift();
        if (next) {
            next.resolve(Date.now() - next.queuedAt);
            return;
        }
        this.active = Math.max(0, this.active - 1);
    }
}
