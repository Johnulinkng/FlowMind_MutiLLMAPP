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
        try {
            await this.embeddingQueue.add("process-doc", data, {
                jobId: data.docId,
                removeOnComplete: true,
                removeOnFail: 100,
            });
        } catch (err: any) {
            const msg = String(err?.message ?? "");
            if (msg.includes("already exists") || msg.includes("Job is already waiting")) {
                console.log(`[DocumentProcessor] Job already queued/active for doc ${data.docId}, skipping duplicate enqueue.`);
                return;
            }
            throw err;
        }
    }
}
