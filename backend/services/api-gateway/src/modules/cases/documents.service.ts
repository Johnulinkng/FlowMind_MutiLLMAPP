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

        // Async Background Processing: Document Parsing, Chunking, and Embedding (M4 decoupled flow)
        setImmediate(() => {
            this.processDocument(doc.id, caseId, storagePath, filename, docType).catch(err => {
                console.error(`Failed to process document ${doc.id}`, err);
                this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
            });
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
        const txtPath = `${filePath}.txt`;

        try {
            text = await fs.readFile(txtPath, "utf-8");
            console.log(`[DocumentService] Using cached text for ${filename}`);
        } catch (e) {
            // Need to parse
            if (ext === ".pdf") {
                const pdf = require("pdf-parse");
                const dataBuffer = await fs.readFile(filePath);
                try {
                    const pdfData = await pdf(dataBuffer);
                    text = pdfData.text;
                } catch (pdfErr) {
                    console.warn(`[DocumentService] pdf-parse failed internally for ${filename}, falling back to empty text:`, pdfErr);
                    text = "";
                }
            } else if (ext === ".docx") {
                const result = await mammoth.extractRawText({ path: filePath });
                text = result.value;
            } else if (ext === ".txt") {
                text = await fs.readFile(filePath, "utf-8");
            } else {
                console.log(`[DocumentService] Skipping unsupported file parsing for ${filename}`);
                return; // unsupported for embedding
            }

            if (!text || text.trim().length < 50) {
                if (ext === ".pdf" || ext === ".docx") {
                    console.log(`[DocumentService] Text too short, suspecting scanned image. Triggering Qwen-Long OCR Fallback...`);
                    text = await this.extractTextViaQwenLong(filePath);
                }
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

            // 4. Write embeddings to DashVector / Qdrant instances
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
            prompt = `你是一个专门用于提炼专利申请书(Patent App)核心信息的智能算法。
请准确提取文本中的专利信息。返回严格的纯JSON格式：
{ "patentNo": "申请号", "name": "发明名称标题", "abstract": "核心技术方案摘要" }。如果没有找到，请使用空字符串。
TEXT: ${text.slice(0, 15000)}`;
        } else if (type === "oa_notice") {
            prompt = `你是一个顶级的专利审查意见网络分析算法(OA Extraction AI)。精准阅读中文审查意见通知书（OA），提取审查员驳回的核心逻辑。
请100%严格遵循JSON输出，提取 'opinions' 数组。针对每条独立意见，结构必须为：
- 'opinionType' (必须为: 新颖性, 创造性, 清楚性问题, 形式缺陷, 或其他)
- 'claimNo' (发生该缺陷对应的权利要求编号, 如 "1-3,5")
- 'coreIssue' (浓缩为不超过50字的审查员核心意见)
严禁带有 markdown 块。
TEXT: ${text.slice(0, 20000)}`;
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

    private async extractTextViaQwenLong(filePath: string): Promise<string> {
        try {
            const DASH_SCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || "sk-949c5af1b60546e99a54d28a12e0a9ec";
            const OpenAI = require("openai");
            const fsModule = require("fs");
            
            const client = new OpenAI({
                apiKey: DASH_SCOPE_API_KEY,
                baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1"
            });

            const file = await client.files.create({
                file: fsModule.createReadStream(filePath),
                purpose: "file-extract"
            });
            console.log(`[DocumentService] Uploaded to DashScope OCR. File ID: ${file.id}`);

            const completion = await client.chat.completions.create({
                model: "qwen-long",
                messages: [
                    { role: "system", content: "You are an elite document OCR extraction engine. Your ONLY task is to extract ALL the textual content from the provided document accurately, maintaining the original structure, paragraphs, and lists. Do NOT summarize. Do NOT add conversational filler. Output ONLY the raw extracted text." },
                    { role: "system", content: `fileid://${file.id}` },
                    { role: "user", content: "Please perform OCR and extract all text from this document." }
                ],
                temperature: 0.1
            });

            return completion.choices[0].message.content || "";
        } catch (err) {
            console.error("[DocumentService] qwen-long OCR Fallback failed:", err);
            return "";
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

    async getDocumentText(docId: string): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const ext = path.extname(doc.filename).toLowerCase();
        let text = "";
        const txtPath = `${doc.storagePath}.txt`;

        try {
            text = await fs.readFile(txtPath, "utf-8");
        } catch (e) {
            // Not cached, parse it
            try {
                if (ext === ".pdf") {
                    const pdf = require("pdf-parse");
                    const dataBuffer = await fs.readFile(doc.storagePath);
                    try {
                        const pdfData = await pdf(dataBuffer);
                        text = pdfData.text;
                    } catch (pdfErr) {
                        console.warn(`[DocumentService] pdf-parse fatal throw on ${doc.filename}, forcing scanned document fallback. Error:`, pdfErr);
                        text = "";
                    }
                } else if (ext === ".docx" || ext === ".doc") {
                    const result = await mammoth.extractRawText({ path: doc.storagePath });
                    text = result.value;
                } else if (ext === ".txt" || ext === ".md") {
                    text = await fs.readFile(doc.storagePath, "utf-8");
                } else {
                    throw new Error("Unsupported document type for direct text analysis.");
                }

                if (!text || text.trim().length < 50) {
                    if (ext === ".pdf" || ext === ".docx" || ext === ".doc") {
                        text = await this.extractTextViaQwenLong(doc.storagePath);
                    }
                }

                if (text && text.trim().length > 0) {
                    await fs.writeFile(txtPath, text, "utf-8").catch(err => console.error("Cache write failed:", err));
                }
            } catch (err) {
                console.error(`Failed to read document text for ${docId}:`, err);
                throw new Error(`Failed to extract text from document: ${doc.filename}`);
            }
        }

        if (!text || text.trim().length === 0) {
            text = "[System Warning: The document text could not be extracted even after OCR attempts. This is likely because the document consists entirely of unreadable scanned images or encrypted layers. Please politely inform the user that you currently only support standard texts and ask them to provide a clearer version.]";
        }
        
        return text;
    }
}
