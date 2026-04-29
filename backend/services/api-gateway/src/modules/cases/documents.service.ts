import { Injectable, NotFoundException } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StoreService, type StoredDocument } from "../storage/store.service";
import { AgentClientService } from "../agent/agent.service";
import { extractTextWithGemini } from "./gemini-file";
import * as mammoth from "mammoth";
import { forwardRef, Inject } from "@nestjs/common";
import { XMLParser } from "fast-xml-parser";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { DocumentProcessor } from "./document.processor";
// pdf-parse v2: class-based API wrapping pdfjs-dist
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PDFParse } = require("pdf-parse");

const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;
const CASES_COLLECTION = "cases_collection";

function readVectorSize(vectors: unknown): number | null {
    if (!vectors || typeof vectors !== "object") return null;
    const direct = (vectors as { size?: unknown }).size;
    if (typeof direct === "number") return direct;

    const first = Object.values(vectors as Record<string, any>)[0];
    return typeof first?.size === "number" ? first.size : null;
}

async function qdrantRequest(url: string, init?: RequestInit) {
    const response = await fetch(url, init);
    const text = await response.text();
    let json: any = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        // keep raw text for error reporting
    }
    return { response, text, json };
}

async function ensureQdrantCollection(qdrantUrl: string, collectionName: string) {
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
    if (currentDim === EMBEDDING_DIMENSIONS) return;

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

async function createQdrantCollection(collectionUrl: string) {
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

        if (!isDuplicate) {
            await fs.writeFile(storagePath, buffer);
        }

        const docType = this.inferTypeFromFilename(filename);

        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename,
            type: docType,
            parseStatus: isDuplicate ? "completed" : "pending",
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };

        const existingDoc = await this.store.documents.findOne({ id, caseId });
        if (!existingDoc) {
             await this.store.documents.insertOne(doc);
        }

        if (!isDuplicate) {
             await this.store.fileRegistry.insertOne({
                 raw_hash: rawHash,
                 doc_id: id,
                 rag_status: "not_indexed",
                 rag_namespace: caseId
             });

            if (intent === "vectorize") {
                this.documentProcessor.addEmbeddingJob({
                    docId: doc.id, caseId, storagePath, filename, docType
                }).catch((err: any) => {
                    console.error(`Failed to process document ${doc.id}`, err);
                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
                });
            } else {
                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });
            }
        }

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

    async processDocumentInternal(docId: string, caseId: string, filePath: string, filename: string, docType: string) {
        await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "processing" } });

        let text = "";
        const ext = path.extname(filename).toLowerCase();
        const txtPath = `${filePath}.txt`;

        try {
            text = await fs.readFile(txtPath, "utf-8");
            console.log(`[DocumentService] Using cached text for ${filename}`);
        } catch (e) {
            if (ext === ".txt" || ext === ".md") {
                text = await fs.readFile(filePath, "utf-8");
            } else if (ext === ".docx") {
                // mammoth: DOCX → plain text (no Gemini quota consumed)
                console.log(`[DocumentService] Extracting ${filename} with mammoth...`);
                const buf = await fs.readFile(filePath);
                const result = await mammoth.extractRawText({ buffer: buf });
                text = result.value;
            } else if (ext === ".pdf") {
                // PDF → Gemini for advanced Markdown extraction and OCR for scanned documents
                console.log(`[DocumentService] Sending PDF ${filename} to Gemini API for Markdown/OCR extraction...`);
                text = await extractTextWithGemini(filePath, filename);
            } else if (ext === ".doc") {
                // Old .doc format: try mammoth (limited support), fallback to Gemini
                console.log(`[DocumentService] Extracting ${filename} (.doc) with mammoth fallback...`);
                try {
                    const buf = await fs.readFile(filePath);
                    const result = await mammoth.extractRawText({ buffer: buf });
                    text = result.value;
                } catch {
                    console.log(`[DocumentService] mammoth failed for .doc, falling back to Gemini...`);
                    text = await extractTextWithGemini(filePath, filename);
                }
            } else if ([".png", ".jpg", ".jpeg"].includes(ext)) {
                console.log(`[DocumentService] Sending image ${filename} to Gemini File API for OCR...`);
                text = await extractTextWithGemini(filePath, filename);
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
                 } catch(err) {
                      text = buf;
                 }
            } else {
                console.log(`[DocumentService] Unsupported file type, skipping: ${filename}`);
                return;
            }

            if (text && text.trim().length > 0) {
                await fs.writeFile(txtPath, text, "utf-8").catch(err => console.error("Cache write failed:", err));
            }
        }

        if (!text || text.trim().length === 0) return;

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
            const embeddingStart = Date.now();
            // Route through LiteLLM proxy using the platform embedding model.
            const response = await fetch(`${LITELLM_PROXY_EMBED}/v1/embeddings`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${LITELLM_KEY_EMBED}`
                },
                body: JSON.stringify({
                    model: EMBEDDING_MODEL,
                    input: chunks.slice(0, 10), // Limit to 10 chunks to avoid timeout/rate limits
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
            console.log(`[DocumentService] Generated ${vecCount} embeddings in ${Date.now() - embeddingStart}ms.`);

            // 4. Write embeddings to Qdrant
            const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";
            if (vecCount > 0 && embs.data) {
                const firstDim = Array.isArray(embs.data[0]?.embedding) ? embs.data[0].embedding.length : 0;
                if (firstDim !== EMBEDDING_DIMENSIONS) {
                    throw new Error(`Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${firstDim}`);
                }
                await ensureQdrantCollection(QDRANT_URL, CASES_COLLECTION);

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

                const qdrantRes = await fetch(`${QDRANT_URL}/collections/${CASES_COLLECTION}/points?wait=true`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ points })
                });

                if (!qdrantRes.ok) {
                    console.warn(`[DocumentService] Failed to index vectors: ${await qdrantRes.text()}`);
                } else {
                    console.log(`[DocumentService] Successfully indexed ${vecCount} points to RAG ${CASES_COLLECTION}!`);
                }
            }
            
        } catch (e) {
            console.error(`[DocumentService] Embedding failed for ${filename}`, e);
        }

        // 5. Intelligent Extraction via LiteLLM
        try {
            await this.extractDocumentIntelligence(docId, caseId, text, docType);
            await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "completed" } });
        } catch (err) {
            console.error(`[DocumentService] Intelligent Extraction failed for ${filename}`, err);
            await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "failed" } });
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

    async getCachedDocumentInfo(docId: string): Promise<{ filename: string; text: string; parseStatus?: StoredDocument["parseStatus"] }> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const ext = path.extname(doc.filename).toLowerCase();
        const txtPath = `${doc.storagePath}.txt`;
        let text = "";

        if (ext === ".txt" || ext === ".md") {
            try {
                text = await fs.readFile(doc.storagePath, "utf-8");
            } catch {
                text = "";
            }
        }

        if (!text) {
            try {
                text = await fs.readFile(txtPath, "utf-8");
            } catch {
                text = "";
            }
        }

        return { filename: doc.filename, text, parseStatus: doc.parseStatus };
    }

    async getDocumentText(docId: string): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const ext = path.extname(doc.filename).toLowerCase();
        const txtPath = `${doc.storagePath}.txt`;

        // Poll for cached text up to 8s (background processDocument may still be running)
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                const cached = await fs.readFile(txtPath, "utf-8");
                if (cached && cached.trim().length > 0) return cached;
            } catch {
                // not ready yet
            }
            if (attempt < 3) await new Promise(r => setTimeout(r, 2000));
        }

        // Synchronous fallback parse — mirrors processDocument routing (mammoth/pdf-parse first, Gemini for images)
        let text = "";
        try {
            if (ext === ".txt" || ext === ".md") {
                text = await fs.readFile(doc.storagePath, "utf-8");
            } else if (ext === ".docx") {
                const buf = await fs.readFile(doc.storagePath);
                const result = await mammoth.extractRawText({ buffer: buf });
                text = result.value;
            } else if (ext === ".pdf") {
                text = await extractTextWithGemini(doc.storagePath, doc.filename);
            } else if (ext === ".doc") {
                try {
                    const buf = await fs.readFile(doc.storagePath);
                    const result = await mammoth.extractRawText({ buffer: buf });
                    text = result.value;
                } catch {
                    text = await extractTextWithGemini(doc.storagePath, doc.filename);
                }
            } else if ([".png", ".jpg", ".jpeg"].includes(ext)) {
                text = await extractTextWithGemini(doc.storagePath, doc.filename);
            }

            if (text && text.trim().length > 0) {
                await fs.writeFile(txtPath, text, "utf-8").catch(err => console.error("Cache write failed:", err));
            }
        } catch (err) {
            console.error(`[DocumentService] getDocumentText fallback failed for ${docId}:`, err);
        }

        return text || "";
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
