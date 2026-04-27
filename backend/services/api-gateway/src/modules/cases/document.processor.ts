import { Injectable, OnModuleInit, OnModuleDestroy, forwardRef, Inject } from "@nestjs/common";
import { Queue, Worker, Job } from "bullmq";
import * as Redis from "ioredis";
import { DocumentsService } from "./documents.service";

export interface ProcessDocumentJob {
    docId: string;
    caseId: string;
    storagePath: string;
    filename: string;
    docType: string;
}

@Injectable()
export class DocumentProcessor implements OnModuleInit, OnModuleDestroy {
    private static readonly OCR_LOCK_TTL_SECONDS = 1800;
    private embeddingQueue: Queue;
    private worker!: Worker;
    private connection: Redis.Redis;

    constructor(
        @Inject(forwardRef(() => DocumentsService))
        private readonly documentsService: DocumentsService
    ) {
        this.connection = new Redis.default(process.env.REDIS_URL || "redis://localhost:6379", {
             maxRetriesPerRequest: null,
        });
        this.embeddingQueue = new Queue("embeddingQueue", { connection: this.connection });
    }

    async onModuleInit() {
        this.worker = new Worker(
            "embeddingQueue",
            async (job: Job<ProcessDocumentJob>) => {
                await this.handleProcessJob(job.data, String(job.id));
            },
            {
                connection: this.connection,
                concurrency: 1, // STRICTLY 1 to prevent OOM
            }
        );

        this.worker.on("completed", (job) => {
            console.log(`[DocumentProcessor] Job ${job.id} completed!`);
        });

        this.worker.on("failed", (job, err) => {
            console.error(`[DocumentProcessor] Job ${job?.id} failed:`, err.message);
        });
    }

    async onModuleDestroy() {
        await this.embeddingQueue.close();
        await this.worker.close();
        await this.connection.quit();
    }

    async addEmbeddingJob(data: ProcessDocumentJob) {
        await this.embeddingQueue.add("process-doc", data);
    }

    async handleProcessJob(data: ProcessDocumentJob, jobId = "manual") {
        const { docId, caseId, storagePath, filename, docType } = data;
        const lockKey = `doc:ocr:lock:${docId}`;
        const lockToken = `${jobId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        const lockAcquired = await this.connection.set(
            lockKey,
            lockToken,
            "EX",
            DocumentProcessor.OCR_LOCK_TTL_SECONDS,
            "NX"
        );

        if (lockAcquired !== "OK") {
            console.log(`[DocumentProcessor] Skip job ${jobId} for ${filename}: OCR lock already held for ${docId}`);
            return;
        }

        try {
            console.log(`[DocumentProcessor] Starting job ${jobId} for ${filename}`);
            // @ts-ignore
            await this.documentsService.processDocumentInternal(docId, caseId, storagePath, filename, docType);
        } finally {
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
        }
    }
}
