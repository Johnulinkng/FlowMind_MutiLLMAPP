"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var DocumentProcessor_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.DocumentProcessor = void 0;
const common_1 = require("@nestjs/common");
const bullmq_1 = require("bullmq");
const Redis = require("ioredis");
const documents_service_1 = require("./documents.service");
let DocumentProcessor = class DocumentProcessor {
    static { DocumentProcessor_1 = this; }
    documentsService;
    static OCR_LOCK_TTL_SECONDS = 1800;
    static OCR_CANCEL_TTL_SECONDS = 3600;
    static CANCEL_KEY_PREFIX = "doc:ocr:cancel:";
    embeddingQueue;
    worker;
    connection;
    constructor(documentsService) {
        this.documentsService = documentsService;
        this.connection = new Redis.default(process.env.REDIS_URL || "redis://localhost:6379", {
            maxRetriesPerRequest: null,
        });
        this.embeddingQueue = new bullmq_1.Queue("embeddingQueue", { connection: this.connection });
    }
    async onModuleInit() {
        this.worker = new bullmq_1.Worker("embeddingQueue", async (job) => {
            await this.handleProcessJob(job.data, String(job.id));
        }, {
            connection: this.connection,
            concurrency: 20, // Increased to allow Ark OCR async polling without blocking
        });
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
    async addEmbeddingJob(data) {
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
    getJobId(docId, parseMode) {
        const raw = `${docId}:${parseMode}`;
        return `docm_${Buffer.from(raw, "utf8").toString("base64url")}`;
    }
    getCancelKey(docId, parseMode) {
        return `${DocumentProcessor_1.CANCEL_KEY_PREFIX}${docId}:${parseMode}`;
    }
    async requestCancellation(docId, parseMode, reason = "cancelled") {
        await this.connection.set(this.getCancelKey(docId, parseMode), reason, "EX", DocumentProcessor_1.OCR_CANCEL_TTL_SECONDS);
    }
    async clearCancellation(docId, parseMode) {
        await this.connection.del(this.getCancelKey(docId, parseMode));
    }
    async isCancellationRequested(docId, parseMode) {
        const exists = await this.connection.exists(this.getCancelKey(docId, parseMode));
        return exists === 1;
    }
    async removeQueuedJob(docId, parseMode) {
        const job = await this.embeddingQueue.getJob(this.getJobId(docId, parseMode));
        if (!job)
            return false;
        const state = await job.getState();
        const removableStates = new Set(["waiting", "delayed", "paused", "prioritized"]);
        if (!removableStates.has(state))
            return false;
        await job.remove();
        return true;
    }
    async handleProcessJob(data, jobId = "manual") {
        const { docId, caseId, storagePath, filename, docType, parseMode } = data;
        if (await this.isCancellationRequested(docId, parseMode)) {
            console.log(`[DocumentProcessor] Skip job ${jobId} for ${filename}: cancel requested for ${docId}`);
            return;
        }
        const lockKey = `doc:ocr:lock:${docId}:${parseMode}`;
        const lockToken = `${jobId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        // 30 seconds dynamic lock to prevent deadlock on worker crash
        const lockAcquired = await this.connection.set(lockKey, lockToken, "EX", 30, "NX");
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
        }
        finally {
            clearInterval(watchdog);
            const releaseScript = `
                if redis.call("GET", KEYS[1]) == ARGV[1] then
                    return redis.call("DEL", KEYS[1])
                end
                return 0
            `;
            try {
                await this.connection.eval(releaseScript, 1, lockKey, lockToken);
            }
            catch (err) {
                console.warn(`[DocumentProcessor] Failed to release OCR lock ${lockKey} for job ${jobId}: ${err?.message || err}`);
            }
            try {
                await this.clearCancellation(docId, parseMode);
            }
            catch (err) {
                console.warn(`[DocumentProcessor] Failed to clear cancellation flag for ${docId} in job ${jobId}: ${err?.message || err}`);
            }
        }
    }
};
exports.DocumentProcessor = DocumentProcessor;
exports.DocumentProcessor = DocumentProcessor = DocumentProcessor_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, common_1.Inject)((0, common_1.forwardRef)(() => documents_service_1.DocumentsService))),
    __metadata("design:paramtypes", [documents_service_1.DocumentsService])
], DocumentProcessor);
