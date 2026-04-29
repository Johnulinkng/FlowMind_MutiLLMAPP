import { Injectable, OnModuleInit, OnModuleDestroy, forwardRef, Inject } from "@nestjs/common";
import { Queue, Worker, Job } from "bullmq";
import * as Redis from "ioredis";
import * as path from "node:path";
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
                const { docId, caseId, storagePath, filename, docType } = job.data;
                console.log(`[DocumentProcessor] Starting job ${job.id} for ${filename}`);
                // @ts-ignore
                await this.documentsService.processDocumentInternal(docId, caseId, storagePath, filename, docType);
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
        const ext = path.extname(data.filename).toLowerCase();
        const geminiHeavy = [".pdf", ".doc", ".png", ".jpg", ".jpeg"].includes(ext);
        const defaultDelay = geminiHeavy ? 120_000 : 0;
        const configuredDelay = Number(process.env.DOCUMENT_PROCESSING_DELAY_MS ?? defaultDelay);
        const delay = Number.isFinite(configuredDelay) && configuredDelay > 0 ? configuredDelay : 0;
        await this.embeddingQueue.add("process-doc", data, { delay });
        if (delay > 0) {
            console.log(`[DocumentProcessor] Delayed background parsing for ${data.filename} by ${delay}ms`);
        }
    }
}
