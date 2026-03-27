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

        // Ensure case exists
        const c = await this.store.cases.findOne({ id: caseId, lawyerId });
        if (!c) throw new NotFoundException("Case not found");

        const id = this.createId("doc");
        const ext = path.extname(filename);
        const diskFilename = `${id}${ext}`;
        const storagePath = path.join(this.uploadDir, diskFilename);

        // Decode base64
        const buffer = Buffer.from(base64Content, 'base64');
        await fs.writeFile(storagePath, buffer);

        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename,
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };

        await this.store.documents.insertOne(doc);

        // Async Background Processing: Document Parsing, Chunking, and Embedding
        this.processDocument(doc.id, storagePath, filename).catch(err => {
            console.error(`Failed to process document ${id}`, err);
        });

        return doc;
    }

    private async processDocument(docId: string, filePath: string, filename: string) {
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
    }

    async listDocuments(caseId: string, lawyerId: string) {
        return this.store.documents.find({ caseId, lawyerId }).sort({ uploadedAt: -1 }).toArray();
    }
}
