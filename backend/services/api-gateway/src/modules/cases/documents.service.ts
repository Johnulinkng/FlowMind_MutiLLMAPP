import { HttpException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StoreService, type StoredDocument } from "../storage/store.service";
import { AgentClientService } from "../agent/agent.service";
import { DocumentProcessingCancelledError, extractTextWithArk } from "./ark-file";
import * as mammoth from "mammoth";
import { forwardRef, Inject } from "@nestjs/common";
import { XMLParser } from "fast-xml-parser";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { DocumentProcessor } from "./document.processor";
// pdf-parse v2: class-based API wrapping pdfjs-dist
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PDFParse } = require("pdf-parse");
const DOCUMENT_READY_TIMEOUT_MS = 300_000;
const DOCUMENT_READY_POLL_MS = 1_000;

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** Wrapper: PDFParse v2 class API → simple async { text, numpages } */
async function parsePdfBuffer(buf: Buffer): Promise<{ text: string; numpages: number }> {
    const parser = new PDFParse({ data: buf, verbosity: 0 });
    await parser.load();
    const result = await parser.getText();
    return { text: result.text ?? "", numpages: result.total ?? result.pages?.length ?? 0 };
}


@Injectable()
export class DocumentsService {
    private readonly uploadDir = path.join(process.cwd(), "uploads");

    constructor(
        private readonly store: StoreService,
        private readonly agentClientService: AgentClientService,
        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor
    ) { }

    async onModuleInit() {
        await fs.mkdir(this.uploadDir, { recursive: true });
    }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }

    async uploadDocumentBase64(
        caseId: string,
        lawyerId: string,
        filename: string,
        base64Content: string,
        intent: "vectorize" | "agent_read" = "vectorize"
    ): Promise<StoredDocument> {

        // Ensure case exists for persistent cases
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            const c = await this.store.cases.findOne({ id: caseId, lawyerId });
            if (!c) throw new NotFoundException("Case not found");
        }

        const buffer = Buffer.from(base64Content, 'base64');
        // Scope deduplication to the specific case to avoid Database UNIQUE INDEX collisions 
        // across different namespaces in fileRegistry and documents collections.
        const rawHash = crypto.createHash("sha256").update(buffer).update(caseId).digest("hex");

        let id: string;
        let isDuplicate = false;

        const existingRegistry = await this.store.fileRegistry.findOne({ raw_hash: rawHash });
        if (existingRegistry) {
            id = existingRegistry.doc_id;
            isDuplicate = true;
            console.log(`[DocumentService] Deduplication match for ${filename}, reusing doc ${id}`);
        } else {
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
        const hasCachedText = (await this.readCachedText(txtPath)).length > 0;
        const initialStatus: StoredDocument["parseStatus"] =
            intent === "vectorize"
                ? (hasCachedText ? "completed" : "pending")
                : "failed";
        const initialParseError = intent === "vectorize" ? undefined : "Text extraction not requested for this upload intent";

        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename,
            type: docType,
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
        } else {
            await this.store.documents.updateOne(
                { id, caseId },
                {
                    $set: {
                        filename,
                        type: docType,
                        sizeBytes: buffer.length,
                        storagePath,
                        parseStatus: initialStatus,
                        ...(initialParseError ? { parseError: initialParseError } : {})
                    },
                    ...(initialParseError ? {} : { $unset: { parseError: "" } })
                }
            );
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
        const latestStatus = latestDoc?.parseStatus;
        const shouldQueue =
            intent === "vectorize" &&
            !hasCachedText &&
            latestStatus !== "processing";

        if (shouldQueue) {
            await this.store.documents.updateOne(
                { id, caseId },
                { $set: { parseStatus: "pending" }, $unset: { parseError: "" } }
            );

            this.documentProcessor.addEmbeddingJob({
                docId: id, caseId, storagePath, filename, docType
            }).catch((err: any) => {
                console.error(`Failed to process document ${id}`, err);
                this.store.documents.updateOne({
                    id
                }, {
                    $set: {
                        parseStatus: "failed",
                        parseError: err?.message || "Failed to enqueue document processing job"
                    }
                });
            });
        } else if (intent !== "vectorize") {
            await this.store.documents.updateOne({
                id
            }, {
                $set: {
                    parseStatus: "failed",
                    parseError: "Text extraction not requested for this upload intent"
                }
            });
        }

        const finalDoc = await this.store.documents.findOne({ id, caseId });
        if (finalDoc) return finalDoc;
        return doc;
    }

    private inferTypeFromFilename(filename: string): string {
        const lower = filename.toLowerCase();
        if (lower.includes("oa") || lower.includes("审查意见") || lower.includes("office action")) {
            return "oa_notice";
        }
        if (lower.includes("申") || lower.includes("app") || lower.includes("请求")) {
            return "patent_app";
        }
        return "translation";
    }

    private async markParseFailed(docId: string, reason: string) {
        await this.store.documents.updateOne(
            { id: docId },
            { $set: { parseStatus: "failed", parseError: reason } }
        );
    }

    private async readCachedText(txtPath: string): Promise<string> {
        try {
            const cached = await fs.readFile(txtPath, "utf-8");
            return cached?.trim() ? cached : "";
        } catch {
            return "";
        }
    }

    private async isCancellationRequested(docId: string): Promise<boolean> {
        if (typeof this.documentProcessor?.isCancellationRequested !== "function") {
            return false;
        }
        try {
            return await this.documentProcessor.isCancellationRequested(docId);
        } catch {
            return false;
        }
    }

    private async throwIfCancelled(docId: string): Promise<void> {
        if (await this.isCancellationRequested(docId)) {
            throw new DocumentProcessingCancelledError("Document processing cancelled");
        }
    }

    async cancelDocumentProcessing(docId: string, reason: string): Promise<void> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        if (doc.parseStatus === "completed") return;

        await this.store.documents.updateOne(
            { id: docId },
            { $set: { parseStatus: "failed", parseError: reason } }
        );

        if (typeof this.documentProcessor?.requestCancellation === "function") {
            await this.documentProcessor.requestCancellation(docId, reason);
        }
        if (typeof this.documentProcessor?.removeQueuedJob === "function") {
            try {
                await this.documentProcessor.removeQueuedJob(docId);
            } catch (err: any) {
                console.warn(`[DocumentService] Failed removing queued job for ${docId}: ${err?.message || err}`);
            }
        }
    }

    async waitUntilDocumentReady(
        docId: string,
        options?: { maxWaitMs?: number; pollMs?: number; cancelOnTimeout?: boolean }
    ): Promise<{ filename: string; text: string }> {
        const maxWaitMs = options?.maxWaitMs ?? DOCUMENT_READY_TIMEOUT_MS;
        const pollMs = options?.pollMs ?? DOCUMENT_READY_POLL_MS;
        const deadline = Date.now() + maxWaitMs;
        const waitSeconds = Math.max(1, Math.ceil(maxWaitMs / 1000));

        while (Date.now() < deadline) {
            const doc = await this.store.documents.findOne({ id: docId });
            if (!doc) throw new NotFoundException("Document not found");

            const text = await this.readCachedText(`${doc.storagePath}.txt`);
            if (text) {
                return { filename: doc.filename, text };
            }

            if (doc.parseStatus === "failed") {
                throw new HttpException(
                    {
                        code: "TEXT_EXTRACTION_FAILED",
                        message: doc.parseError || "Document text extraction failed"
                    },
                    HttpStatus.UNPROCESSABLE_ENTITY
                );
            }

            if (doc.parseStatus === "completed") {
                throw new HttpException(
                    {
                        code: "TEXT_EXTRACTION_FAILED",
                        message: doc.parseError || "Document text cache is missing after completion"
                    },
                    HttpStatus.UNPROCESSABLE_ENTITY
                );
            }

            await sleep(pollMs);
        }

        const reason = `Cancelled by chat timeout (${waitSeconds}s)`;
        if (options?.cancelOnTimeout) {
            await this.cancelDocumentProcessing(docId, reason);
        }

        throw new HttpException(
            {
                code: "DOCUMENT_PROCESSING_TIMEOUT",
                message: `Document text is still processing after waiting ${waitSeconds} seconds`
            },
            HttpStatus.REQUEST_TIMEOUT
        );
    }

    async processDocumentInternal(docId: string, caseId: string, filePath: string, filename: string, docType: string) {
        await this.throwIfCancelled(docId);
        await this.store.documents.updateOne(
            { id: docId },
            { $set: { parseStatus: "processing" }, $unset: { parseError: "" } }
        );

        let text = "";
        const ext = path.extname(filename).toLowerCase();
        const txtPath = `${filePath}.txt`;

        try {
            text = await this.readCachedText(txtPath);
            if (text) {
                console.log(`[DocumentService] Using cached text for ${filename}`);
            } else if (ext === ".txt" || ext === ".md") {
                text = await fs.readFile(filePath, "utf-8");
            } else if (ext === ".docx") {
                // mammoth: DOCX -> plain text (no OCR provider quota consumed)
                console.log(`[DocumentService] Extracting ${filename} with mammoth...`);
                const buf = await fs.readFile(filePath);
                const result = await mammoth.extractRawText({ buffer: buf });
                text = result.value;
            } else if (ext === ".pdf") {
                // PDF -> Ark Responses API for Markdown extraction and OCR
                console.log(`[DocumentService] Sending PDF ${filename} to Ark API for Markdown/OCR extraction...`);
                text = await extractTextWithArk(filePath, filename, undefined, {
                    cancellationCheck: async () => this.isCancellationRequested(docId)
                });
            } else if (ext === ".doc") {
                // Old .doc format: try mammoth (limited support), fallback to Ark OCR
                console.log(`[DocumentService] Extracting ${filename} (.doc) with mammoth fallback...`);
                try {
                    const buf = await fs.readFile(filePath);
                    const result = await mammoth.extractRawText({ buffer: buf });
                    text = result.value;
                } catch {
                    console.log(`[DocumentService] mammoth failed for .doc, falling back to Ark OCR...`);
                    text = await extractTextWithArk(filePath, filename, undefined, {
                        cancellationCheck: async () => this.isCancellationRequested(docId)
                    });
                }
            } else if ([".png", ".jpg", ".jpeg"].includes(ext)) {
                console.log(`[DocumentService] Sending image ${filename} to Ark API for OCR...`);
                text = await extractTextWithArk(filePath, filename, undefined, {
                    cancellationCheck: async () => this.isCancellationRequested(docId)
                });
            } else if (ext === ".xml") {
                console.log(`[DocumentService] Parsing XML ${filename} natively...`);
                const buf = await fs.readFile(filePath, "utf-8");
                const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
                try {
                    const parsed = parser.parse(buf);
                    text = JSON.stringify(parsed); // Serialize flat for general text split if no schema
                    // Try to extract claims and desc safely
                    let claims = "";
                    let desc = "";
                    if (parsed["patent-data"]) {
                        claims = JSON.stringify(parsed["patent-data"].claims || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.claims || "");
                        desc = JSON.stringify(parsed["patent-data"].description || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.description || "");
                    }
                    if (claims.length > 50 || desc.length > 50) {
                        text = "CLAIMS:\n" + claims + "\n\nDESCRIPTION:\n" + desc;
                    }
                } catch {
                    text = buf;
                }
            } else {
                throw new Error(`Unsupported file type: ${ext || "unknown"}`);
            }

            if (!text || text.trim().length === 0) {
                throw new Error("Extracted text is empty");
            }

            await this.throwIfCancelled(docId);
            if (!await this.readCachedText(txtPath)) {
                await fs.writeFile(txtPath, text, "utf-8");
            }

            const persisted = await this.readCachedText(txtPath);
            if (!persisted) {
                throw new Error("Failed to persist non-empty text cache");
            }
            text = persisted;
        } catch (err: any) {
            const reason = err?.message || "Document text extraction failed";
            await this.markParseFailed(docId, reason);
            throw err;
        }

        await this.throwIfCancelled(docId);
        // 2. Chunking (naive 500 chars overlapping windows)
        const chunks: string[] = [];
        const CHUNK_SIZE = 500;
        const OVERLAP = 50;
        let index = 0;
        while (index < text.length) {
            chunks.push(text.slice(index, index + CHUNK_SIZE));
            index += CHUNK_SIZE - OVERLAP;
        }

        console.log(`[DocumentService] Parsed and chunked ${filename} into ${chunks.length} chunks.`);

        // 3. Vectorization via LiteLLM Proxy (unified model access layer)
        const LITELLM_PROXY_EMBED = process.env.LITELLM_PROXY_BASE_URL || "http://litellm:4000";
        const LITELLM_KEY_EMBED = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

        try {
            await this.throwIfCancelled(docId);
            const embeddingStart = Date.now();
            // Route through LiteLLM proxy using the configured dashscope/text-embedding-v3 model
            const response = await fetch(`${LITELLM_PROXY_EMBED}/v1/embeddings`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${LITELLM_KEY_EMBED}`
                },
                body: JSON.stringify({
                    model: "dashscope/text-embedding-v3",
                    input: chunks.slice(0, 10), // Limit to 10 chunks to avoid timeout/rate limits
                    drop_params: true
                })
            });

            if (!response.ok) {
                const err = await response.text();
                throw new Error(`LiteLLM Embedding API error: ${err}`);
            }

            const embs = await response.json();
            const vecCount = embs.data?.length ?? 0;
            console.log(`[DocumentService] Generated ${vecCount} embeddings in ${Date.now() - embeddingStart}ms.`);

            // 4. Write embeddings to Qdrant
            const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";
            if (vecCount > 0 && embs.data) {
                const points = embs.data.map((embObj: any, idx: number) => ({
                    id: require("crypto").randomUUID(),
                    vector: embObj.embedding,
                    payload: {
                        caseId,
                        docId,
                        filename,
                        chunkIndex: idx,
                        text: chunks[idx]
                    }
                }));

                const qdrantRes = await fetch(`${QDRANT_URL}/collections/cases_collection/points?wait=true`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ points })
                });

                if (!qdrantRes.ok) {
                    console.warn(`[DocumentService] Failed to index vectors: ${await qdrantRes.text()}`);
                } else {
                    console.log(`[DocumentService] Successfully indexed ${vecCount} points to RAG cases_collection!`);
                }
            }
            
        } catch (e) {
            console.error(`[DocumentService] Embedding failed for ${filename}`, e);
        }

        // 5. Intelligent Extraction via LiteLLM
        try {
            await this.throwIfCancelled(docId);
            await this.extractDocumentIntelligence(docId, caseId, text, docType);
            await this.store.documents.updateOne(
                { id: docId },
                { $set: { parseStatus: "completed" }, $unset: { parseError: "" } }
            );
        } catch (err: any) {
            console.error(`[DocumentService] Intelligent Extraction failed for ${filename}`, err);
            await this.markParseFailed(docId, err?.message || "Document intelligence extraction failed");
            throw err;
        }
    }

    private async extractDocumentIntelligence(docId: string, caseId: string, text: string, type: string) {
        let data: any = null;
        try {
            data = await this.agentClientService.extractDocumentIntelligence(type, text);
        } catch (err) {
            console.error(`[DocumentsService] Extraction call failed for ${docId}:`, err);
            throw err;
        }

        if (!data) return;

        if (type === "translation" && Array.isArray(data.sections)) {
            const sections = data.sections.map((s: any, i: number) => ({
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
        } else if (type === "patent_app") {
            const update: any = {};
            if (data.patentNo) update.patentNo = data.patentNo;
            if (data.name) update.title = data.name; // Use it to auto-update case title if it was generic
            if (Object.keys(update).length > 0) {
                await this.store.cases.updateOne({ id: caseId }, { $set: update });
                console.log(`[DocumentService] Extracted Application Info for Case ${caseId}:`, update);
            }
        } else if (type === "oa_notice" && Array.isArray(data.opinions)) {
            const opinions = data.opinions.map((o: any) => ({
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

    async listDocuments(caseId: string, lawyerId: string) {
        return this.store.documents.find({ caseId, lawyerId }).sort({ uploadedAt: -1 }).toArray();
    }

    async deleteDocument(caseId: string, lawyerId: string, docId: string) {
        const doc = await this.store.documents.findOne({ id: docId });
        // Ensure ownership if not temp case
        if (!caseId.startsWith("temp_") && doc?.lawyerId !== lawyerId) {
            throw new Error("Unauthorized");
        }
        if (!doc) return { status: "deleted" };
        
        await this.store.documents.deleteOne({ id: docId });
        return { status: "deleted" };
    }

    async updateDocumentStatus(caseId: string, lawyerId: string, docId: string, reviewStatus: string) {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!caseId.startsWith("temp_") && doc?.lawyerId !== lawyerId) {
            throw new Error("Unauthorized");
        }
        await this.store.documents.updateOne({ id: docId }, { $set: { reviewStatus: reviewStatus as any } });
        return { status: "updated", reviewStatus };
    }

    async listTranslations(caseId: string, lawyerId: string) {
        // Find docs for case
        const docs = await this.listDocuments(caseId, lawyerId);
        const docIds = docs.map(d => d.id);

        if (docIds.length === 0) return [];

        return this.store.translations.find({ documentId: { $in: docIds } }).toArray();
    }

    async saveTranslations(caseId: string, lawyerId: string, sections: { id: string; target: string }[]) {
        // Find the first translation record for this case and update its sections
        const docs = await this.listDocuments(caseId, lawyerId);
        const docIds = docs.map(d => d.id);
        if (docIds.length === 0) throw new NotFoundException("No documents found for this case");

        const existing = await this.store.translations.findOne({ documentId: { $in: docIds } });
        if (!existing) throw new NotFoundException("No translation record found for this case");

        // Merge updated sections into existing ones
        const updatedSections = (existing.sections || []).map((sec: any) => {
            const updated = sections.find(s => s.id === sec.id);
            return updated ? { ...sec, target: updated.target, status: "reviewed" } : sec;
        });

        await this.store.translations.updateOne(
            { id: existing.id },
            { $set: { sections: updatedSections, version: (existing.version || 1) + 1 } }
        );
        return { status: "saved", updatedCount: sections.length };
    }

    async getDocumentText(docId: string): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const txtPath = `${doc.storagePath}.txt`;
        const cached = await this.readCachedText(txtPath);
        if (cached) return cached;

        if (doc.parseStatus === "failed") {
            throw new HttpException(
                {
                    code: "TEXT_EXTRACTION_FAILED",
                    message: doc.parseError || "Document text extraction failed"
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        if (doc.parseStatus === "pending" || doc.parseStatus === "processing" || !doc.parseStatus) {
            throw new HttpException(
                {
                    code: "TEXT_NOT_READY",
                    message: "Document text is processing"
                },
                HttpStatus.ACCEPTED
            );
        }

        throw new HttpException(
            {
                code: "TEXT_EXTRACTION_FAILED",
                message: doc.parseError || "Document text cache is missing after completion"
            },
            HttpStatus.UNPROCESSABLE_ENTITY
        );
    }

    /** Returns both filename and parsed text — used by the stream controller for inline injection. */
    async getDocumentInfo(docId: string): Promise<{ filename: string; text: string }> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const text = await this.getDocumentText(docId);
        return { filename: doc.filename, text };
    }

    /** Returns the document record with storagePath for direct file access (e.g. Gemini File API upload). */
    async getDocumentRecord(docId: string): Promise<StoredDocument> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        return doc;
    }

}
