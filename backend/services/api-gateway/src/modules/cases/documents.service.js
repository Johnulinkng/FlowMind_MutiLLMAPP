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
Object.defineProperty(exports, "__esModule", { value: true });
exports.DocumentsService = void 0;
const common_1 = require("@nestjs/common");
const node_child_process_1 = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const node_util_1 = require("node:util");
const store_service_1 = require("../storage/store.service");
const agent_service_1 = require("../agent/agent.service");
const ark_file_1 = require("./ark-file");
const mammoth = require("mammoth");
const common_2 = require("@nestjs/common");
const fast_xml_parser_1 = require("fast-xml-parser");
const document_processor_1 = require("./document.processor");
const ocr_provider_1 = require("./ocr-provider");
const parser_router_1 = require("./parser-router");
const DOCUMENT_READY_TIMEOUT_MS = 300_000;
const DOCUMENT_READY_POLL_MS = 1_000;
const PAGE_SEPARATOR_PREFIX = "<§§FM_PAGE";
const EXACT_PAGED_OCR_CONCURRENCY = 8;
const EXACT_PAGE_FAILED_PLACEHOLDER = "[PAGE_OCR_FAILED]";
const TOFU_CHAR_PATTERN = /[■□▢▣▤▥▦▧▨▩▪▫◼◻◾◽█▓▒]+/g;
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;
const CASES_COLLECTION = "cases_collection";
function readVectorSize(vectors) {
    if (!vectors || typeof vectors !== "object")
        return null;
    const direct = vectors.size;
    if (typeof direct === "number")
        return direct;
    const first = Object.values(vectors)[0];
    return typeof first?.size === "number" ? first.size : null;
}
async function qdrantRequest(url, init) {
    const response = await fetch(url, init);
    const text = await response.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch {
        // keep raw text for error reporting
    }
    return { response, text, json };
}
async function ensureQdrantCollection(qdrantUrl, collectionName) {
    const collectionUrl = `${qdrantUrl}/collections/${collectionName}`;
    const info = await qdrantRequest(collectionUrl);
    if (info.response.status === 404) {
        await createQdrantCollection(collectionUrl);
        return;
    }
    if (!info.response.ok) {
        throw new Error(`Qdrant collection check failed: ${info.response.status} ${info.text}`);
    }
    const result = info.json?.result;
    const currentDim = readVectorSize(result?.config?.params?.vectors);
    const pointsCount = Number(result?.points_count ?? 0);
    if (currentDim === EMBEDDING_DIMENSIONS)
        return;
    if (pointsCount === 0) {
        const deleted = await qdrantRequest(collectionUrl, { method: "DELETE" });
        if (!deleted.response.ok) {
            throw new Error(`Qdrant collection reset failed: ${deleted.response.status} ${deleted.text}`);
        }
        await createQdrantCollection(collectionUrl);
        return;
    }
    throw new Error(`Qdrant collection ${collectionName} dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${currentDim ?? "unknown"}`);
}
async function createQdrantCollection(collectionUrl) {
    const created = await qdrantRequest(collectionUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            vectors: { size: EMBEDDING_DIMENSIONS, distance: "Cosine" },
        }),
    });
    if (!created.response.ok) {
        throw new Error(`Qdrant collection creation failed: ${created.response.status} ${created.text}`);
    }
}
const execFileAsync = (0, node_util_1.promisify)(node_child_process_1.execFile);
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
let DocumentsService = class DocumentsService {
    store;
    agentClientService;
    documentProcessor;
    uploadDir = path.join(process.cwd(), "uploads");
    previewWarmups = new Set();
    constructor(store, agentClientService, documentProcessor) {
        this.store = store;
        this.agentClientService = agentClientService;
        this.documentProcessor = documentProcessor;
    }
    async onModuleInit() {
        await fs.mkdir(this.uploadDir, { recursive: true });
    }
    createId(prefix) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }
    async uploadDocumentBase64(caseId, lawyerId, filename, base64Content, intent = "agent_read") {
        // Ensure case exists for persistent cases
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            const c = await this.store.cases.findOne({ id: caseId, lawyerId });
            if (!c)
                throw new common_1.NotFoundException("Case not found");
        }
        const buffer = Buffer.from(base64Content, 'base64');
        // Scope deduplication to the specific case to avoid Database UNIQUE INDEX collisions 
        // across different namespaces in fileRegistry and documents collections.
        const rawHash = crypto.createHash("sha256").update(buffer).update(caseId).digest("hex");
        let id;
        let isDuplicate = false;
        const existingRegistry = await this.store.fileRegistry.findOne({ raw_hash: rawHash });
        if (existingRegistry) {
            id = existingRegistry.doc_id;
            isDuplicate = true;
            console.log(`[DocumentService] Deduplication match for ${filename}, reusing doc ${id}`);
        }
        else {
            id = this.createId("doc");
        }
        const ext = path.extname(filename);
        const diskFilename = `${id}${ext}`;
        const storagePath = path.join(this.uploadDir, diskFilename);
        const txtPath = `${storagePath}.txt`;
        if (!isDuplicate) {
            await fs.writeFile(storagePath, buffer);
        }
        const docType = this.inferTypeFromFilename(filename);
        const hasCachedDefaultText = (await this.readCachedText(this.getTextCachePath(storagePath, "default"))).length > 0;
        const hasCachedExactText = (await this.readCachedText(this.getTextCachePath(storagePath, "exact"))).length > 0;
        const initialStatusByMode = {
            default: hasCachedDefaultText ? "completed" : "pending",
            exact: hasCachedExactText ? "completed" : "pending",
        };
        const initialErrorByMode = {};
        const initialStatus = initialStatusByMode.default;
        const initialParseError = initialErrorByMode.default;
        const doc = {
            id,
            caseId,
            lawyerId,
            filename,
            type: docType,
            parseStatusByMode: initialStatusByMode,
            parseErrorByMode: initialErrorByMode,
            parseStatus: initialStatus,
            parseError: initialParseError,
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };
        const existingDoc = await this.store.documents.findOne({ id, caseId });
        if (!existingDoc) {
            await this.store.documents.insertOne(doc);
        }
        else {
            await this.store.documents.updateOne({ id, caseId }, {
                $set: {
                    filename,
                    type: docType,
                    sizeBytes: buffer.length,
                    storagePath,
                    parseStatusByMode: initialStatusByMode,
                    parseErrorByMode: initialErrorByMode,
                    parseStatus: initialStatus,
                    ...(initialParseError ? { parseError: initialParseError } : {})
                },
                ...(initialParseError ? {} : { $unset: { parseError: "" } })
            });
        }
        if (!isDuplicate) {
            await this.store.fileRegistry.insertOne({
                raw_hash: rawHash,
                doc_id: id,
                rag_status: "not_indexed",
                rag_namespace: caseId
            });
        }
        const latestDoc = await this.store.documents.findOne({ id, caseId });
        const latestStatus = latestDoc ? this.getModeStatus(latestDoc, "default") : "pending";
        const shouldQueue = intent === "vectorize" &&
            !hasCachedDefaultText &&
            latestStatus !== "processing";
        if (shouldQueue) {
            await this.setModeStatus(id, "default", "pending");
            await this.clearModeError(id, "default");
            this.documentProcessor.addEmbeddingJob({
                docId: id, caseId, storagePath, filename, docType, parseMode: "default"
            }).catch((err) => {
                console.error(`Failed to process document ${id}`, err);
                this.setModeFailed(id, "default", err?.message || "Failed to enqueue document processing job").catch(() => { });
            });
        }
        const finalDoc = await this.store.documents.findOne({ id, caseId });
        if (finalDoc)
            return finalDoc;
        return doc;
    }
    inferTypeFromFilename(filename) {
        const lower = filename.toLowerCase();
        if (lower.includes("oa") || lower.includes("审查意见") || lower.includes("office action")) {
            return "oa_notice";
        }
        if (lower.includes("申") || lower.includes("app") || lower.includes("请求")) {
            return "patent_app";
        }
        return "translation";
    }
    async readCachedText(txtPath) {
        try {
            const cached = await fs.readFile(txtPath, "utf-8");
            return cached?.trim() ? cached : "";
        }
        catch {
            return "";
        }
    }
    getTextCachePath(storagePath, parseMode) {
        return parseMode === "exact" ? `${storagePath}.exact.txt` : `${storagePath}.txt`;
    }
    getModeStatus(doc, parseMode) {
        if (parseMode === "default") {
            return doc.parseStatusByMode?.default ?? doc.parseStatus ?? "pending";
        }
        return doc.parseStatusByMode?.exact ?? "pending";
    }
    getModeError(doc, parseMode) {
        if (parseMode === "default") {
            return doc.parseErrorByMode?.default ?? doc.parseError;
        }
        return doc.parseErrorByMode?.exact;
    }
    async readBestAvailableText(doc, parseMode) {
        const ext = path.extname(doc.filename).toLowerCase();
        if ((ext === ".txt" || ext === ".md" || ext === ".csv") && parseMode === "default") {
            try {
                const rawText = await fs.readFile(doc.storagePath, "utf-8");
                if (rawText.trim())
                    return { text: rawText, sourceParseMode: "default" };
            }
            catch {
                // Fall through to cached text.
            }
        }
        const requested = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
        if (requested)
            return { text: requested, sourceParseMode: parseMode };
        if (parseMode === "default") {
            const exact = await this.readCachedText(this.getTextCachePath(doc.storagePath, "exact"));
            if (exact)
                return { text: exact, sourceParseMode: "exact" };
        }
        return { text: "", sourceParseMode: parseMode };
    }
    canWarmupPreviewText(filename) {
        const strategy = parser_router_1.ParserRouter.resolve(path.extname(filename), "default");
        return strategy === "read_text" || strategy === "docx_mammoth" || strategy === "xml_native";
    }
    schedulePreviewTextWarmup(doc) {
        if (!this.canWarmupPreviewText(doc.filename))
            return;
        const key = `${doc.id}:default`;
        if (this.previewWarmups.has(key))
            return;
        this.previewWarmups.add(key);
        void this.warmupPreviewText(doc).catch((err) => {
            console.warn(`[DocumentService] Preview warmup failed for ${doc.filename}: ${err?.message || err}`);
        }).finally(() => {
            this.previewWarmups.delete(key);
        });
    }
    async warmupPreviewText(doc) {
        if (await this.readCachedText(this.getTextCachePath(doc.storagePath, "default")))
            return;
        await this.setModeStatus(doc.id, "default", "processing");
        await this.clearModeError(doc.id, "default");
        try {
            const strategy = parser_router_1.ParserRouter.resolve(path.extname(doc.filename), "default");
            const text = await this.extractTextByStrategy(strategy, {
                docId: doc.id,
                filePath: doc.storagePath,
                filename: doc.filename,
                parseMode: "default"
            });
            if (!text || !text.trim()) {
                throw new Error("Extracted preview text is empty");
            }
            await fs.writeFile(this.getTextCachePath(doc.storagePath, "default"), text, "utf-8");
            await this.setModeStatus(doc.id, "default", "completed");
            await this.clearModeError(doc.id, "default");
            console.log(`[DocumentService] Preview text warmed for ${doc.filename} (${text.length} chars)`);
        }
        catch (err) {
            await this.setModeFailed(doc.id, "default", err?.message || "Preview text extraction failed");
            throw err;
        }
    }
    async setModeStatus(docId, parseMode, status) {
        const setPayload = {
            [`parseStatusByMode.${parseMode}`]: status,
        };
        if (parseMode === "default") {
            setPayload.parseStatus = status;
        }
        await this.store.documents.updateOne({ id: docId }, { $set: setPayload });
    }
    async clearModeError(docId, parseMode) {
        const unsetPayload = {
            [`parseErrorByMode.${parseMode}`]: "",
        };
        if (parseMode === "default") {
            unsetPayload.parseError = "";
        }
        await this.store.documents.updateOne({ id: docId }, { $unset: unsetPayload });
    }
    async setModeError(docId, parseMode, reason) {
        const setPayload = {
            [`parseErrorByMode.${parseMode}`]: reason,
        };
        if (parseMode === "default") {
            setPayload.parseError = reason;
        }
        await this.store.documents.updateOne({ id: docId }, { $set: setPayload });
    }
    async setModeFailed(docId, parseMode, reason) {
        await this.setModeStatus(docId, parseMode, "failed");
        await this.setModeError(docId, parseMode, reason);
    }
    async isCancellationRequested(docId, parseMode) {
        if (typeof this.documentProcessor?.isCancellationRequested !== "function") {
            return false;
        }
        try {
            return await this.documentProcessor.isCancellationRequested(docId, parseMode);
        }
        catch {
            return false;
        }
    }
    async throwIfCancelled(docId, parseMode) {
        if (await this.isCancellationRequested(docId, parseMode)) {
            throw new ark_file_1.DocumentProcessingCancelledError("Document processing cancelled");
        }
    }
    async cancelDocumentProcessing(docId, reason, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        if (this.getModeStatus(doc, parseMode) === "completed")
            return;
        await this.setModeFailed(docId, parseMode, reason);
        if (typeof this.documentProcessor?.requestCancellation === "function") {
            await this.documentProcessor.requestCancellation(docId, parseMode, reason);
        }
        if (typeof this.documentProcessor?.removeQueuedJob === "function") {
            try {
                await this.documentProcessor.removeQueuedJob(docId, parseMode);
            }
            catch (err) {
                console.warn(`[DocumentService] Failed removing queued job for ${docId} (${parseMode}): ${err?.message || err}`);
            }
        }
    }
    async ensureDocumentText(docId, options) {
        const parseMode = options?.parseMode ?? "default";
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const cached = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
        if (cached) {
            return { filename: doc.filename, text: cached };
        }
        const currentStatus = this.getModeStatus(doc, parseMode);
        if (currentStatus === "failed") {
            throw new common_1.HttpException({
                code: "TEXT_EXTRACTION_FAILED",
                message: this.getModeError(doc, parseMode) || `Document text extraction failed (${parseMode})`,
                parseMode
            }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
        }
        if (currentStatus !== "processing") {
            await this.queueDocumentProcessing(docId, parseMode);
        }
        return this.waitUntilDocumentReady(docId, {
            parseMode,
            maxWaitMs: options?.maxWaitMs,
            pollMs: options?.pollMs,
            cancelOnTimeout: options?.cancelOnTimeout
        });
    }
    async queueDocumentProcessing(docId, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const cached = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
        if (cached)
            return;
        const currentStatus = this.getModeStatus(doc, parseMode);
        if (currentStatus === "processing")
            return;
        await this.setModeStatus(docId, parseMode, "pending");
        await this.clearModeError(docId, parseMode);
        try {
            await this.documentProcessor.addEmbeddingJob({
                docId: doc.id,
                caseId: doc.caseId,
                storagePath: doc.storagePath,
                filename: doc.filename,
                docType: doc.type ?? this.inferTypeFromFilename(doc.filename),
                parseMode
            });
        }
        catch (err) {
            const message = String(err?.message || "");
            const duplicateJob = message.toLowerCase().includes("job") && message.toLowerCase().includes("exists");
            if (!duplicateJob) {
                await this.setModeFailed(docId, parseMode, err?.message || "Failed to enqueue document processing job");
                throw err;
            }
        }
    }
    async waitUntilDocumentReady(docId, options) {
        const parseMode = options?.parseMode ?? "default";
        const maxWaitMs = options?.maxWaitMs ?? DOCUMENT_READY_TIMEOUT_MS;
        const pollMs = options?.pollMs ?? DOCUMENT_READY_POLL_MS;
        const deadline = Date.now() + maxWaitMs;
        const waitSeconds = Math.max(1, Math.ceil(maxWaitMs / 1000));
        while (Date.now() < deadline) {
            const doc = await this.store.documents.findOne({ id: docId });
            if (!doc)
                throw new common_1.NotFoundException("Document not found");
            const text = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
            if (text) {
                return { filename: doc.filename, text };
            }
            if (this.getModeStatus(doc, parseMode) === "failed") {
                throw new common_1.HttpException({
                    code: "TEXT_EXTRACTION_FAILED",
                    message: this.getModeError(doc, parseMode) || "Document text extraction failed",
                    parseMode
                }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
            }
            if (this.getModeStatus(doc, parseMode) === "completed") {
                throw new common_1.HttpException({
                    code: "TEXT_EXTRACTION_FAILED",
                    message: this.getModeError(doc, parseMode) || "Document text cache is missing after completion",
                    parseMode
                }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
            }
            await sleep(pollMs);
        }
        const reason = `Cancelled by chat timeout (${waitSeconds}s)`;
        if (options?.cancelOnTimeout) {
            await this.cancelDocumentProcessing(docId, reason, parseMode);
        }
        throw new common_1.HttpException({
            code: "DOCUMENT_PROCESSING_TIMEOUT",
            message: `Document text is still processing after waiting ${waitSeconds} seconds`,
            parseMode
        }, common_1.HttpStatus.REQUEST_TIMEOUT);
    }
    async runCommand(command, args, context) {
        try {
            await execFileAsync(command, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
        }
        catch (err) {
            const stderr = String(err?.stderr || "").trim();
            const suffix = stderr ? `: ${stderr}` : "";
            throw new Error(`${context} failed (${command})${suffix}`);
        }
    }
    async convertOfficeToPdf(inputPath, outDir) {
        await this.runCommand("soffice", ["--headless", "--convert-to", "pdf", "--outdir", outDir, inputPath], "LibreOffice conversion");
        const expected = path.join(outDir, `${path.parse(inputPath).name}.pdf`);
        try {
            await fs.access(expected);
            return expected;
        }
        catch {
            const entries = await fs.readdir(outDir);
            const pdfFiles = entries.filter(name => name.toLowerCase().endsWith(".pdf"));
            if (pdfFiles.length === 0) {
                throw new Error(`No PDF output found after converting ${path.basename(inputPath)}`);
            }
            if (pdfFiles.length === 1) {
                return path.join(outDir, pdfFiles[0]);
            }
            const stats = await Promise.all(pdfFiles.map(async (name) => {
                const fullPath = path.join(outDir, name);
                const stat = await fs.stat(fullPath);
                return { fullPath, mtimeMs: stat.mtimeMs };
            }));
            stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
            return stats[0].fullPath;
        }
    }
    async splitPdfToPagePdfs(pdfPath, outPrefix) {
        const outPattern = `${outPrefix}-%d.pdf`;
        await this.runCommand("pdfseparate", [pdfPath, outPattern], "PDF page splitting");
        const dir = path.dirname(outPrefix);
        const prefix = `${path.basename(outPrefix)}-`;
        const entries = await fs.readdir(dir);
        const pageFiles = entries
            .filter(name => name.startsWith(prefix) && name.toLowerCase().endsWith(".pdf"))
            .sort((a, b) => {
            const pageA = Number.parseInt(a.slice(prefix.length).replace(/\.pdf$/i, ""), 10);
            const pageB = Number.parseInt(b.slice(prefix.length).replace(/\.pdf$/i, ""), 10);
            if (Number.isNaN(pageA) || Number.isNaN(pageB))
                return a.localeCompare(b);
            return pageA - pageB;
        })
            .map(name => path.join(dir, name));
        if (pageFiles.length === 0) {
            throw new Error(`No split PDF pages were produced for ${path.basename(pdfPath)}`);
        }
        return pageFiles;
    }
    async extractPdfByPagedOcr(docId, pdfPath, parseMode) {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-pdf-pages-${docId}-`));
        try {
            const pagePrefix = path.join(tempDir, "page");
            const pagePdfs = await this.splitPdfToPagePdfs(pdfPath, pagePrefix);
            const pageTexts = new Array(pagePdfs.length);
            let nextIndex = 0;
            let failedPageCount = 0;
            const startedAt = Date.now();
            const workerCount = Math.max(1, Math.min(EXACT_PAGED_OCR_CONCURRENCY, pagePdfs.length));
            const workers = Array.from({ length: workerCount }, async () => {
                while (true) {
                    await this.throwIfCancelled(docId, parseMode);
                    const currentIndex = nextIndex;
                    nextIndex += 1;
                    if (currentIndex >= pagePdfs.length) {
                        return;
                    }
                    const pageNo = currentIndex + 1;
                    const pagePdf = pagePdfs[currentIndex];
                    try {
                        const pageText = await (0, ocr_provider_1.extractTextWithDocumentOcr)(pagePdf, path.basename(pagePdf), undefined, {
                            cancellationCheck: async () => this.isCancellationRequested(docId, parseMode)
                        });
                        const normalized = pageText.trim() || EXACT_PAGE_FAILED_PLACEHOLDER;
                        pageTexts[currentIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageNo}§§>\n${normalized}`;
                    }
                    catch (err) {
                        failedPageCount += 1;
                        pageTexts[currentIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageNo}§§>\n${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                        console.warn(`[DocumentService] Exact paged OCR failed at page ${pageNo} for doc ${docId}: ${err?.message || err}`);
                    }
                }
            });
            await Promise.all(workers);
            console.log(`[DocumentService] Exact paged OCR finished docId=${docId} provider=${(0, ocr_provider_1.getDocumentOcrProvider)()} totalPages=${pagePdfs.length} failedPages=${failedPageCount} elapsedMs=${Date.now() - startedAt}`);
            return pageTexts.join("\n\n");
        }
        finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    }
    async parseXmlNatively(filePath, filename) {
        console.log(`[DocumentService] Parsing XML ${filename} natively...`);
        const buf = await fs.readFile(filePath, "utf-8");
        const parser = new fast_xml_parser_1.XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
        try {
            const parsed = parser.parse(buf);
            let text = JSON.stringify(parsed);
            let claims = "";
            let desc = "";
            if (parsed["patent-data"]) {
                claims = JSON.stringify(parsed["patent-data"].claims || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.claims || "");
                desc = JSON.stringify(parsed["patent-data"].description || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.description || "");
            }
            if (claims.length > 50 || desc.length > 50) {
                text = `CLAIMS:\n${claims}\n\nDESCRIPTION:\n${desc}`;
            }
            return text;
        }
        catch {
            return buf;
        }
    }
    async extractTextByStrategy(strategy, options) {
        const { docId, filePath, filename, parseMode } = options;
        if (strategy === "read_text") {
            return fs.readFile(filePath, "utf-8");
        }
        if (strategy === "docx_mammoth") {
            return this.extractDocxRawText(filePath, filename);
        }
        if (strategy === "doc_mammoth_or_ocr") {
            console.log(`[DocumentService] Extracting ${filename} (.doc) with mammoth fallback...`);
            try {
                const buf = await fs.readFile(filePath);
                const result = await mammoth.extractRawText({ buffer: buf });
                return result.value;
            }
            catch {
                console.log(`[DocumentService] mammoth failed for .doc, converting to PDF via LibreOffice...`);
                const docTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-doc-convert-${docId}-`));
                try {
                    const convertedPdf = await this.convertOfficeToPdf(filePath, docTempDir);
                    return (0, ocr_provider_1.extractTextWithDocumentOcr)(convertedPdf, filename.replace(/\.doc$/i, '.pdf'), undefined, {
                        cancellationCheck: async () => this.isCancellationRequested(docId, parseMode)
                    });
                }
                finally {
                    await fs.rm(docTempDir, { recursive: true, force: true });
                }
            }
        }
        if (strategy === "pdf_ocr" || strategy === "image_ocr" || strategy === "binary_ocr") {
            console.log(`[DocumentService] Sending ${filename} to ${(0, ocr_provider_1.getDocumentOcrProvider)()} API for OCR...`);
            return (0, ocr_provider_1.extractTextWithDocumentOcr)(filePath, filename, undefined, {
                cancellationCheck: async () => this.isCancellationRequested(docId, parseMode)
            });
        }
        if (strategy === "xml_native") {
            return this.parseXmlNatively(filePath, filename);
        }
        if (strategy === "pdf_paged_ocr") {
            console.log(`[DocumentService] Running exact paged OCR for PDF ${filename} (split to page PDFs)...`);
            return this.extractPdfByPagedOcr(docId, filePath, parseMode);
        }
        if (strategy === "doc_or_docx_to_pdf_paged_ocr") {
            console.log(`[DocumentService] Running exact pipeline for ${filename}: office -> pdf -> page-pdf OCR...`);
            const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-office-${docId}-`));
            try {
                const pdfPath = await this.convertOfficeToPdf(filePath, tempDir);
                const ocrText = await this.extractPdfByPagedOcr(docId, pdfPath, parseMode);
                if (path.extname(filename).toLowerCase() === ".docx" && this.isLikelyTofuCorruption(ocrText)) {
                    console.warn(`[DocumentService] OCR output for ${filename} appears corrupted (tofu blocks). Falling back to mammoth text.`);
                    const fallbackText = await this.extractDocxRawText(filePath, filename);
                    if (fallbackText.trim())
                        return fallbackText;
                }
                return ocrText;
            }
            finally {
                await fs.rm(tempDir, { recursive: true, force: true });
            }
        }
        throw new Error(`Unsupported file type for parsing strategy: ${strategy}`);
    }
    async extractDocxRawText(filePath, filename) {
        console.log(`[DocumentService] Extracting ${filename} with mammoth...`);
        const buf = await fs.readFile(filePath);
        const result = await mammoth.extractRawText({ buffer: buf });
        return result.value || "";
    }
    isLikelyTofuCorruption(text) {
        const sample = (text || "").slice(0, 200_000);
        const visibleChars = sample.replace(/\s+/g, "");
        if (visibleChars.length < 80)
            return false;
        const tofuChars = (sample.match(TOFU_CHAR_PATTERN) || []).join("").length;
        const replacementChars = (sample.match(/\uFFFD/g) || []).length;
        const suspiciousChars = tofuChars + replacementChars;
        const suspiciousRatio = suspiciousChars / Math.max(visibleChars.length, 1);
        const hasLongTofuRun = /[■□█▓▒]{20,}/.test(sample);
        return hasLongTofuRun || suspiciousRatio >= 0.08;
    }
    async processDocumentInternal(docId, caseId, filePath, filename, docType, parseMode = "default") {
        await this.setModeStatus(docId, parseMode, "processing");
        await this.clearModeError(docId, parseMode);
        const cachePath = this.getTextCachePath(filePath, parseMode);
        let text = "";
        try {
            await this.throwIfCancelled(docId, parseMode);
            text = await this.readCachedText(cachePath);
            if (text) {
                console.log(`[DocumentService] Using cached ${parseMode} text for ${filename}`);
            }
            else {
                const strategy = parser_router_1.ParserRouter.resolve(path.extname(filename), parseMode);
                text = await this.extractTextByStrategy(strategy, { docId, filePath, filename, parseMode });
            }
            if (!text || text.trim().length === 0) {
                throw new Error("Extracted text is empty");
            }
            await this.throwIfCancelled(docId, parseMode);
            if (!await this.readCachedText(cachePath)) {
                await fs.writeFile(cachePath, text, "utf-8");
            }
            const persisted = await this.readCachedText(cachePath);
            if (!persisted) {
                throw new Error("Failed to persist non-empty text cache");
            }
            text = persisted;
        }
        catch (err) {
            const reason = err?.message || "Document text extraction failed";
            await this.setModeFailed(docId, parseMode, reason);
            throw err;
        }
        await this.throwIfCancelled(docId, parseMode);
        if (parseMode === "exact") {
            await this.setModeStatus(docId, "exact", "completed");
            await this.clearModeError(docId, "exact");
            return;
        }
        const chunks = [];
        const CHUNK_SIZE = 500;
        const OVERLAP = 50;
        let index = 0;
        while (index < text.length) {
            chunks.push(text.slice(index, index + CHUNK_SIZE));
            index += CHUNK_SIZE - OVERLAP;
        }
        console.log(`[DocumentService] Parsed and chunked ${filename} into ${chunks.length} chunks.`);
        const LITELLM_PROXY_EMBED = process.env.LITELLM_PROXY_BASE_URL || "http://litellm:4000";
        const LITELLM_KEY_EMBED = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";
        try {
            await this.throwIfCancelled(docId, "default");
            const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";
            await ensureQdrantCollection(QDRANT_URL, CASES_COLLECTION);
            const embeddingStart = Date.now();
            let totalVecCount = 0;
            const BATCH_SIZE = 10;
            for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
                const chunkBatch = chunks.slice(i, i + BATCH_SIZE);
                const response = await fetch(`${LITELLM_PROXY_EMBED}/v1/embeddings`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${LITELLM_KEY_EMBED}`
                    },
                    body: JSON.stringify({
                        model: EMBEDDING_MODEL,
                        input: chunkBatch,
                        dimensions: EMBEDDING_DIMENSIONS,
                        drop_params: true
                    })
                });
                if (!response.ok) {
                    const err = await response.text();
                    throw new Error(`LiteLLM Embedding API error: ${err}`);
                }
                const embs = await response.json();
                const vecCount = embs.data?.length ?? 0;
                if (vecCount > 0 && embs.data) {
                    const firstDim = Array.isArray(embs.data[0]?.embedding) ? embs.data[0].embedding.length : 0;
                    if (firstDim !== EMBEDDING_DIMENSIONS) {
                        throw new Error(`Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${firstDim}`);
                    }
                    const points = embs.data.map((embObj, idx) => ({
                        id: require("crypto").randomUUID(),
                        vector: embObj.embedding,
                        payload: {
                            caseId,
                            docId,
                            filename,
                            chunkIndex: i + idx,
                            text: chunkBatch[idx]
                        }
                    }));
                    const qdrantRes = await fetch(`${QDRANT_URL}/collections/${CASES_COLLECTION}/points?wait=true`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ points })
                    });
                    if (!qdrantRes.ok) {
                        console.warn(`[DocumentService] Failed to index vectors batch: ${await qdrantRes.text()}`);
                    }
                    else {
                        totalVecCount += vecCount;
                    }
                }
            }
            console.log(`[DocumentService] Successfully indexed ${totalVecCount} points to RAG ${CASES_COLLECTION} in ${Date.now() - embeddingStart}ms!`);
        }
        catch (e) {
            console.error(`[DocumentService] Embedding failed for ${filename}`, e);
        }
        try {
            await this.throwIfCancelled(docId, "default");
            await this.extractDocumentIntelligence(docId, caseId, text, docType);
            await this.setModeStatus(docId, "default", "completed");
            await this.clearModeError(docId, "default");
        }
        catch (err) {
            console.error(`[DocumentService] Intelligent Extraction failed for ${filename}`, err);
            await this.setModeFailed(docId, "default", err?.message || "Document intelligence extraction failed");
            throw err;
        }
    }
    async extractDocumentIntelligence(docId, caseId, text, type) {
        let data = null;
        try {
            data = await this.agentClientService.extractDocumentIntelligence(type, text);
        }
        catch (err) {
            console.error(`[DocumentsService] Extraction call failed for ${docId}:`, err);
            throw err;
        }
        if (!data)
            return;
        if (type === "translation" && Array.isArray(data.sections)) {
            const sections = data.sections.map((s, i) => ({
                id: i.toString(),
                source: s.source,
                target: s.target,
                status: 'translated'
            }));
            await this.store.translations.insertOne({
                id: crypto.randomUUID().replace(/-/g, ""),
                documentId: docId,
                srcLang: "auto",
                tgtLang: "zh",
                sections: sections,
                version: 1
            });
            console.log(`[DocumentService] Embedded Translation for Document ${docId}`);
        }
        else if (type === "patent_app") {
            const update = {};
            if (data.patentNo)
                update.patentNo = data.patentNo;
            if (data.name)
                update.title = data.name; // Use it to auto-update case title if it was generic
            if (Object.keys(update).length > 0) {
                await this.store.cases.updateOne({ id: caseId }, { $set: update });
                console.log(`[DocumentService] Extracted Application Info for Case ${caseId}:`, update);
            }
        }
        else if (type === "oa_notice" && Array.isArray(data.opinions)) {
            const opinions = data.opinions.map((o) => ({
                id: crypto.randomUUID().replace(/-/g, ""),
                documentId: docId,
                opinionType: o.opinionType || "other",
                claimNo: o.claimNo || "all",
                coreIssue: o.coreIssue || "Unspecified"
            }));
            if (opinions.length > 0) {
                await this.store.oaOpinions.insertMany(opinions);
                console.log(`[DocumentService] Extracted ${opinions.length} OA Opinions for Document ${docId}`);
            }
        }
    }
    async listDocuments(caseId, lawyerId) {
        return this.store.documents.find({ caseId, lawyerId }).sort({ uploadedAt: -1 }).toArray();
    }
    async deleteDocument(caseId, lawyerId, docId) {
        const doc = await this.store.documents.findOne({ id: docId });
        // Ensure ownership if not temp case
        if (!caseId.startsWith("temp_") && doc?.lawyerId !== lawyerId) {
            throw new Error("Unauthorized");
        }
        if (!doc)
            return { status: "deleted" };
        const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";
        // 1. Delete vectors from Qdrant associated with the docId
        try {
            console.log(`[DocumentService] Deleting Qdrant vectors for Document ${docId}`);
            const deleteRes = await fetch(`${QDRANT_URL}/collections/${CASES_COLLECTION}/points/delete?wait=true`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    filter: {
                        must: [
                            {
                                key: "docId",
                                match: { value: docId }
                            }
                        ]
                    }
                })
            });
            if (!deleteRes.ok) {
                console.warn(`[DocumentService] Qdrant deletion response not OK: ${await deleteRes.text()}`);
            }
        }
        catch (err) {
            console.error(`[DocumentService] Failed to delete Qdrant points for Document ${docId}:`, err);
        }
        // 2. Clear MongoDB collections associated with the docId
        try {
            console.log(`[DocumentService] Deleting MongoDB translations for Document ${docId}`);
            await this.store.translations.deleteMany({ documentId: docId });
            console.log(`[DocumentService] Deleting MongoDB opinions for Document ${docId}`);
            await this.store.oaOpinions.deleteMany({ documentId: docId });
            console.log(`[DocumentService] Deleting MongoDB fileRegistry entries for Document ${docId}`);
            await this.store.fileRegistry.deleteMany({ doc_id: docId });
        }
        catch (err) {
            console.error(`[DocumentService] Failed to clean up DB collections for Document ${docId}:`, err);
        }
        // 3. Delete physical files from disk (doc.storagePath and its cached text files)
        if (doc.storagePath) {
            try {
                console.log(`[DocumentService] Deleting storage file from disk: ${doc.storagePath}`);
                await fs.unlink(doc.storagePath).catch(() => { });
                const defaultTextPath = `${doc.storagePath}.txt`;
                console.log(`[DocumentService] Deleting default text cache: ${defaultTextPath}`);
                await fs.unlink(defaultTextPath).catch(() => { });
                const exactTextPath = `${doc.storagePath}.exact.txt`;
                console.log(`[DocumentService] Deleting exact text cache: ${exactTextPath}`);
                await fs.unlink(exactTextPath).catch(() => { });
            }
            catch (err) {
                console.error(`[DocumentService] Error deleting storage files for Document ${docId}:`, err);
            }
        }
        // 4. Delete the document record itself
        console.log(`[DocumentService] Deleting document metadata from MongoDB: ${docId}`);
        await this.store.documents.deleteOne({ id: docId });
        return { status: "deleted" };
    }
    async updateDocumentStatus(caseId, lawyerId, docId, reviewStatus) {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!caseId.startsWith("temp_") && doc?.lawyerId !== lawyerId) {
            throw new Error("Unauthorized");
        }
        await this.store.documents.updateOne({ id: docId }, { $set: { reviewStatus: reviewStatus } });
        return { status: "updated", reviewStatus };
    }
    async listTranslations(caseId, lawyerId) {
        // Find docs for case
        const docs = await this.listDocuments(caseId, lawyerId);
        const docIds = docs.map(d => d.id);
        if (docIds.length === 0)
            return [];
        return this.store.translations.find({ documentId: { $in: docIds } }).toArray();
    }
    async saveTranslations(caseId, lawyerId, sections) {
        // Find the first translation record for this case and update its sections
        const docs = await this.listDocuments(caseId, lawyerId);
        const docIds = docs.map(d => d.id);
        if (docIds.length === 0)
            throw new common_1.NotFoundException("No documents found for this case");
        const existing = await this.store.translations.findOne({ documentId: { $in: docIds } });
        if (!existing)
            throw new common_1.NotFoundException("No translation record found for this case");
        // Merge updated sections into existing ones
        const updatedSections = (existing.sections || []).map((sec) => {
            const updated = sections.find(s => s.id === sec.id);
            return updated ? { ...sec, target: updated.target, status: "reviewed" } : sec;
        });
        await this.store.translations.updateOne({ id: existing.id }, { $set: { sections: updatedSections, version: (existing.version || 1) + 1 } });
        return { status: "saved", updatedCount: sections.length };
    }
    async getCachedDocumentInfo(docId, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const { text, sourceParseMode } = await this.readBestAvailableText(doc, parseMode);
        const parseStatus = text ? "completed" : this.getModeStatus(doc, parseMode);
        return { filename: doc.filename, text, parseStatus, sourceParseMode };
    }
    async getDocumentTextPayload(docId, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const { text, sourceParseMode } = await this.readBestAvailableText(doc, parseMode);
        if (text) {
            return {
                filename: doc.filename,
                text,
                parseStatus: "completed",
                ready: true,
                parseMode,
                sourceParseMode
            };
        }
        const modeStatus = this.getModeStatus(doc, parseMode);
        const modeError = this.getModeError(doc, parseMode);
        if (modeStatus === "failed") {
            throw new common_1.HttpException({
                code: "TEXT_EXTRACTION_FAILED",
                message: modeError || "Document text extraction failed",
                parseMode
            }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
        }
        if (parseMode === "default") {
            if (this.canWarmupPreviewText(doc.filename)) {
                this.schedulePreviewTextWarmup(doc);
            } else if (modeStatus !== "processing") {
                await this.queueDocumentProcessing(docId, parseMode);
            }
        } else if (modeStatus !== "processing") {
            await this.queueDocumentProcessing(docId, parseMode);
        }
        return {
            filename: doc.filename,
            text: "",
            parseStatus: modeStatus || "pending",
            ready: false,
            parseMode,
            sourceParseMode: parseMode
        };
    }
    async getDocumentText(docId, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const { text } = await this.readBestAvailableText(doc, parseMode);
        if (text)
            return text;
        const modeStatus = this.getModeStatus(doc, parseMode);
        const modeError = this.getModeError(doc, parseMode);
        if (modeStatus === "failed") {
            throw new common_1.HttpException({
                code: "TEXT_EXTRACTION_FAILED",
                message: modeError || "Document text extraction failed",
                parseMode
            }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
        }
        if (modeStatus === "pending" || modeStatus === "processing" || !modeStatus) {
            throw new common_1.HttpException({
                code: "TEXT_NOT_READY",
                message: "Document text is processing",
                parseMode
            }, common_1.HttpStatus.ACCEPTED);
        }
        throw new common_1.HttpException({
            code: "TEXT_EXTRACTION_FAILED",
            message: modeError || "Document text cache is missing after completion",
            parseMode
        }, common_1.HttpStatus.UNPROCESSABLE_ENTITY);
    }
    /** Returns both filename and parsed text — used by the stream controller for inline injection. */
    async getDocumentInfo(docId, parseMode = "default") {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        const text = await this.getDocumentText(docId, parseMode);
        return { filename: doc.filename, text };
    }
    /** Returns the document record with storagePath for direct file access (e.g. Gemini File API upload). */
    async getDocumentRecord(docId) {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc)
            throw new common_1.NotFoundException("Document not found");
        return doc;
    }
};
exports.DocumentsService = DocumentsService;
exports.DocumentsService = DocumentsService = __decorate([
    (0, common_1.Injectable)(),
    __param(2, (0, common_2.Inject)((0, common_2.forwardRef)(() => document_processor_1.DocumentProcessor))),
    __metadata("design:paramtypes", [store_service_1.StoreService,
        agent_service_1.AgentClientService,
        document_processor_1.DocumentProcessor])
], DocumentsService);
