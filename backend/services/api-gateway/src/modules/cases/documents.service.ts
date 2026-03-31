import { Injectable, NotFoundException } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StoreService, type StoredDocument } from "../storage/store.service";
import * as mammoth from "mammoth";

@Injectable()
export class DocumentsService {
    private readonly uploadDir = path.join(process.cwd(), "uploads");

    constructor(private readonly store: StoreService) { }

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
        base64Content: string
    ): Promise<StoredDocument> {

        // Ensure case exists for persistent cases
        if (!caseId.startsWith("temp_")) {
            const c = await this.store.cases.findOne({ id: caseId, lawyerId });
            if (!c) throw new NotFoundException("Case not found");
        }

        const id = this.createId("doc");
        const ext = path.extname(filename);
        const diskFilename = `${id}${ext}`;
        const storagePath = path.join(this.uploadDir, diskFilename);

        // Decode base64
        const buffer = Buffer.from(base64Content, 'base64');
        await fs.writeFile(storagePath, buffer);

        const docType = this.inferTypeFromFilename(filename);

        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename,
            type: docType,
            parseStatus: "pending",
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };

        await this.store.documents.insertOne(doc);

        // Async Background Processing: Document Parsing, Chunking, and Embedding
        this.processDocument(doc.id, caseId, storagePath, filename, docType).catch(err => {
            console.error(`Failed to process document ${id}`, err);
            this.store.documents.updateOne({ id }, { $set: { parseStatus: "failed" } });
        });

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

    private async processDocument(docId: string, caseId: string, filePath: string, filename: string, docType: string) {
        await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "processing" } });

        let text = "";
        const ext = path.extname(filename).toLowerCase();

        // 1. Parsing
        if (ext === ".pdf") {
            const pdf = require("pdf-parse");
            const dataBuffer = await fs.readFile(filePath);
            const pdfData = await pdf(dataBuffer);
            text = pdfData.text;
        } else if (ext === ".docx") {
            const result = await mammoth.extractRawText({ path: filePath });
            text = result.value;
        } else if (ext === ".txt") {
            text = await fs.readFile(filePath, "utf-8");
        } else {
            console.log(`[DocumentService] Skipping unsupported file parsing for ${filename}`);
            return; // unsupported for embedding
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

        // 3. Vectorization with DashScope text-embedding-v3
        const DASH_SCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || "sk-949c5af1b60546e99a54d28a12e0a9ec";
        
        try {
            const embeddingStart = Date.now();
            // In a real scenario we might batch this better for large documents.
            // Using compatible-mode/v1/embeddings
            const response = await fetch("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/embeddings", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${DASH_SCOPE_API_KEY}`
                },
                body: JSON.stringify({
                    model: "text-embedding-v3",
                    input: chunks.slice(0, 10) // Limit to 10 chunks to avoid timeout/rate limits in demo
                })
            });

            if (!response.ok) {
                const err = await response.text();
                throw new Error(`DashScope Embedding API error: ${err}`);
            }

            const embs = await response.json();
            const vecCount = embs.data?.length ?? 0;
            console.log(`[DocumentService] Generated ${vecCount} embeddings in ${Date.now() - embeddingStart}ms.`);

            // 4. (TODO) Write to DashVector
            console.log(`[DocumentService] TODO: Write embeddings to DashVector (Missing Endpoint)`);
            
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
        const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
        const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";
        
        // Use Gemini 3.1 Flash for rapid structured extraction
        let prompt = "";
        if (type === "translation") {
            prompt = `You are an elite bilingual legal/patent translator. Split the source text into logical paragraphs and translate each into professional legal Chinese (or English if source is Chinese).
Return ONLY JSON data structure: { "sections": [{ "source": "original string", "target": "translated string" }] }.
TEXT: ${text.slice(0, 15000)}`;
        } else if (type === "patent_app") {
            prompt = `You are a Patent Intelligence AI. Extract the Patent Application Number (patentNo) and Patent Title (name) from the text.
Return strictly JSON formatting: { "patentNo": string, "name": string }. If not found, use empty strings.
TEXT: ${text.slice(0, 8000)}`;
        } else if (type === "oa_notice") {
            prompt = `You are an Office Action Extraction AI. Extract the examiner's opinions into an array of objects.
For each opinion, extract 'opinionType' (must be novelty, inventive_step, clarity, formal, or other), 'claimNo' (which claims are affected, string), and 'coreIssue' (brief summary).
Return strictly JSON formatting: { "opinions": [{ "opinionType": string, "claimNo": string, "coreIssue": string }] }.
TEXT: ${text.slice(0, 10000)}`;
        } else {
            return;
        }

        const response = await fetch(`${LITELLM_PROXY}/v1/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${MASTER_KEY}` },
            body: JSON.stringify({
                model: "gemini/gemini-3.1-flash",
                messages: [{ role: "user", content: prompt }],
                response_format: { type: "json_object" },
                temperature: 0.1
            })
        });

        if (!response.ok) throw new Error("LiteLLM request failed");
        
        const resBody = await response.json();
        const content = resBody.choices[0].message.content;
        // Gemini json output might be wrapped in markdown
        const rawJson = content.replace(/```json/g, '').replace(/```/g, '').trim();
        const data = JSON.parse(rawJson);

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

    async listTranslations(caseId: string, lawyerId: string) {
        // Find docs for case
        const docs = await this.listDocuments(caseId, lawyerId);
        const docIds = docs.map(d => d.id);
        
        if (docIds.length === 0) return [];
        
        return this.store.translations.find({ documentId: { $in: docIds } }).toArray();
    }

    async getDocumentText(docId: string): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const ext = path.extname(doc.filename).toLowerCase();
        let text = "";
        
        try {
            if (ext === ".pdf") {
                const pdf = require("pdf-parse");
                const dataBuffer = await fs.readFile(doc.storagePath);
                const pdfData = await pdf(dataBuffer);
                text = pdfData.text;
            } else if (ext === ".docx" || ext === ".doc") {
                const result = await mammoth.extractRawText({ path: doc.storagePath });
                text = result.value;
            } else if (ext === ".txt" || ext === ".md") {
                text = await fs.readFile(doc.storagePath, "utf-8");
            } else {
                throw new Error("Unsupported document type for direct text analysis.");
            }
        } catch (err) {
            console.error(`Failed to read document text for ${docId}:`, err);
            throw new Error(`Failed to extract text from document: ${doc.filename}`);
        }
        
        return text;
    }
}
