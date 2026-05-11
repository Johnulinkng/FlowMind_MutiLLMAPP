import { Injectable, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { Queue, Worker, Job } from "bullmq";
import * as Redis from "ioredis";
import * as path from "node:path";
import { DocumentsService } from "./documents.service";
import type { ParseMode } from "./parse-mode";

export interface ProcessDocumentJob {
    docId: string;
    caseId: string;
    storagePath: string;
    filename: string;
    docType: string;
    parseMode: ParseMode;
}

@Injectable()
export class DocumentProcessor implements OnModuleInit, OnModuleDestroy {
    private static readonly OCR_LOCK_TTL_SECONDS = 1800;
    private static readonly OCR_CANCEL_TTL_SECONDS = 3600;
    private static readonly CANCEL_KEY_PREFIX = "doc:ocr:cancel:";
    private embeddingQueue: Queue;
    private worker!: Worker;
    private connection: Redis.Redis;

    constructor(
        private readonly documentsService: DocumentsService
    ) {
        console.log("[DocumentProcessor] constructor:start");
        this.connection = new Redis.default(process.env.REDIS_URL || "redis://localhost:6379", {
             maxRetriesPerRequest: null,
             // Redis Stack deployments may not emit the exact ready-state sequence BullMQ expects.
             // Disabling ready-check avoids startup deadlocks while keeping reconnect behavior.
             enableReadyCheck: false,
        });
        this.embeddingQueue = new Queue("embeddingQueue", { connection: this.connection });
        console.log("[DocumentProcessor] constructor:done");
    }

    async onModuleInit() {
        console.log("[DocumentProcessor] onModuleInit:start");
        this.worker = new Worker(
            "embeddingQueue",
            async (job: Job<ProcessDocumentJob>) => {
                await this.handleProcessJob(job.data, String(job.id));
            },
            {
                connection: this.connection,
                concurrency: 20, // Increased to allow Ark OCR async polling without blocking
            }
        );

        this.worker.on("completed", (job) => {
            console.log(`[DocumentProcessor] Job ${job.id} completed!`);
        });

        this.worker.on("failed", (job, err) => {
            console.error(`[DocumentProcessor] Job ${job?.id} failed:`, err.message);
        });
        console.log("[DocumentProcessor] onModuleInit:done");
    }

    async onModuleDestroy() {
        await this.embeddingQueue.close();
        await this.worker.close();
        await this.connection.quit();
    }

    async addEmbeddingJob(data: ProcessDocumentJob) {
        const defaultDelay = 0;
        const configuredDelay = Number(process.env.DOCUMENT_PROCESSING_DELAY_MS ?? defaultDelay);
        const delay = Number.isFinite(configuredDelay) && configuredDelay > 0 ? configuredDelay : 0;
        
        await this.embeddingQueue.add("process-doc", data, {
            jobId: this.getJobId(data.docId, data.parseMode),
            delay,
            removeOnComplete: true,
            removeOnFail: 100
        });
        if (delay > 0) {
            console.log(`[DocumentProcessor] Delayed background parsing for ${data.filename} by ${delay}ms`);
        }
    }

    private getJobId(docId: string, parseMode: ParseMode): string {
        const raw = `${docId}:${parseMode}`;
        return `docm_${Buffer.from(raw, "utf8").toString("base64url")}`;
    }

    private getCancelKey(docId: string, parseMode: ParseMode): string {
        return `${DocumentProcessor.CANCEL_KEY_PREFIX}${docId}:${parseMode}`;
    }

    async requestCancellation(docId: string, parseMode: ParseMode, reason = "cancelled"): Promise<void> {
        await this.connection.set(
            this.getCancelKey(docId, parseMode),
            reason,
            "EX",
            DocumentProcessor.OCR_CANCEL_TTL_SECONDS
        );
    }

    async clearCancellation(docId: string, parseMode: ParseMode): Promise<void> {
        await this.connection.del(this.getCancelKey(docId, parseMode));
    }

    async isCancellationRequested(docId: string, parseMode: ParseMode): Promise<boolean> {
        const exists = await this.connection.exists(this.getCancelKey(docId, parseMode));
        return exists === 1;
    }

    async removeQueuedJob(docId: string, parseMode: ParseMode): Promise<boolean> {
        const job = await this.embeddingQueue.getJob(this.getJobId(docId, parseMode));
        if (!job) return false;
        const state = await job.getState();
        const removableStates = new Set(["waiting", "delayed", "paused", "prioritized"]);
        if (!removableStates.has(state)) return false;
        await job.remove();
        return true;
    }

    async handleProcessJob(data: ProcessDocumentJob, jobId = "manual") {
        const { docId, caseId, storagePath, filename, docType, parseMode } = data;
        if (await this.isCancellationRequested(docId, parseMode)) {
            console.log(`[DocumentProcessor] Skip job ${jobId} for ${filename}: cancel requested for ${docId}`);
            return;
        }

        const lockKey = `doc:ocr:lock:${docId}:${parseMode}`;
        const lockToken = `${jobId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        
        // 30 seconds dynamic lock to prevent deadlock on worker crash
        const lockAcquired = await this.connection.set(
            lockKey,
            lockToken,
            "EX",
            30,
            "NX"
        );

        if (lockAcquired !== "OK") {
            console.log(`[DocumentProcessor] Skip job ${jobId} for ${filename}: OCR lock already held for ${docId}`);
            return;
        }

        // Heartbeat Watchdog to renew lock every 15 seconds
        const watchdog = setInterval(() => {
            const extendScript = `
                if redis.call("GET", KEYS[1]) == ARGV[1] then
                    return redis.call("EXPIRE", KEYS[1], 30)
                end
                return 0
            `;
            this.connection.eval(extendScript, 1, lockKey, lockToken).catch(err => {
                console.warn(`[DocumentProcessor] Watchdog failed to renew lock ${lockKey}: ${err?.message || err}`);
            });
        }, 15000);

        try {
            if (await this.isCancellationRequested(docId, parseMode)) {
                console.log(`[DocumentProcessor] Cancelled job ${jobId} for ${filename} before processing`);
                return;
            }
            console.log(`[DocumentProcessor] Starting job ${jobId} for ${filename}`);
            // @ts-ignore
            await this.documentsService.processDocumentInternal(docId, caseId, storagePath, filename, docType, parseMode);
        } finally {
            clearInterval(watchdog);
            const releaseScript = `
                if redis.call("GET", KEYS[1]) == ARGV[1] then
                    return redis.call("DEL", KEYS[1])
                end
                return 0
            `;
            try {
                await this.connection.eval(releaseScript, 1, lockKey, lockToken);
            } catch (err: any) {
                console.warn(
                    `[DocumentProcessor] Failed to release OCR lock ${lockKey} for job ${jobId}: ${err?.message || err}`
                );
            }

            try {
                await this.clearCancellation(docId, parseMode);
            } catch (err: any) {
                console.warn(
                    `[DocumentProcessor] Failed to clear cancellation flag for ${docId} in job ${jobId}: ${err?.message || err}`
                );
            }
        }
    }
}
