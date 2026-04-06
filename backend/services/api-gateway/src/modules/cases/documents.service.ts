import { Injectable, NotFoundException } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StoreService, type StoredDocument } from "../storage/store.service";
import * as mammoth from "mammoth";
import { extractPdfText } from "./pdf-extract";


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
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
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

        let geminiFileUri: string | undefined;
        try {
            geminiFileUri = await this.ensureGeminiFile(docId, filePath, filename);
        } catch (uploadErr) {
            console.error(`[DocumentService] Failed to secure Gemini File API persistence for ${filename}:`, uploadErr);
        }

        let text = "";
        const ext = path.extname(filename).toLowerCase();
        const txtPath = `${filePath}.txt`;

        try {
            text = await fs.readFile(txtPath, "utf-8");
            console.log(`[DocumentService] Using cached text for ${filename}`);
        } catch (e) {
            // Need to parse
            if (ext === ".pdf") {
                const dataBuffer = await fs.readFile(filePath);
                try {
                    text = await extractPdfText(dataBuffer);
                } catch (pdfErr) {
                    console.warn(`[DocumentService] pdf extract failed for ${filename}, falling back to empty text:`, pdfErr);
                    text = "";
                }
            } else if (ext === ".docx") {
                const result = await mammoth.extractRawText({ path: filePath });
                text = result.value;
            } else if (ext === ".txt") {
                text = await fs.readFile(filePath, "utf-8");
            } else if (ext === ".png" || ext === ".jpg" || ext === ".jpeg") {
                text = ""; // purely visual
            } else {
                console.log(`[DocumentService] Skipping unsupported file parsing for ${filename}`);
                return; // unsupported for embedding
            }

            if (!text || text.trim().length < 50) {
                if ((ext === ".pdf" || ext === ".docx" || ext === ".png" || ext === ".jpg") && geminiFileUri) {
                    console.log(`[DocumentService] Text too short, suspecting scanned image. Triggering Gemini OCR Fallback...`);
                    const mimeMap: Record<string, string> = {
                        ".pdf": "application/pdf",
                        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        ".png": "image/png",
                        ".jpg": "image/jpeg",
                        ".jpeg": "image/jpeg",
                    };
                    text = await this.extractTextViaGeminiURI(geminiFileUri, mimeMap[ext] ?? "application/octet-stream");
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

        // 3. Vectorization via LiteLLM Proxy (unified model access layer)
        const LITELLM_PROXY_EMBED = process.env.LITELLM_PROXY_BASE_URL || "http://litellm:4000";
        const LITELLM_KEY_EMBED = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

        try {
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
                    input: chunks.slice(0, 10) // Limit to 10 chunks to avoid timeout/rate limits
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
            await this.extractDocumentIntelligence(docId, caseId, text, docType);
            await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "completed" } });
        } catch (err) {
            console.error(`[DocumentService] Intelligent Extraction failed for ${filename}`, err);
            await this.store.documents.updateOne({ id: docId }, { $set: { parseStatus: "failed" } });
        }
    }

    private async extractDocumentIntelligence(docId: string, caseId: string, text: string, type: string) {
        const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://litellm:4000";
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
                model: "openai/gpt-5.4",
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

    async ensureGeminiFile(docId: string, filePath: string, filename: string): Promise<string> {
        try {
            const { GoogleAIFileManager } = require("@google/generative-ai/server");
            const apiKey = process.env.GEMINI_API_KEY;
            
            if (!apiKey) throw new Error("GEMINI_API_KEY unconfigured.");

            const doc = await this.store.documents.findOne({ id: docId });
            const fileManager = new GoogleAIFileManager(apiKey);
            let geminiFileUri = doc?.geminiFileUri;

            // 48 hour limit bounds checking (47 hrs buffer)
            const isExpired = !doc?.geminiFileUploadedAt || (Date.now() - doc.geminiFileUploadedAt > 169200000);

            if (!geminiFileUri || isExpired) {
                const ext = filename.toLowerCase();
                let mimeType = "application/octet-stream";
                if (ext.endsWith(".pdf")) mimeType = "application/pdf";
                else if (ext.endsWith(".png")) mimeType = "image/png";
                else if (ext.endsWith(".jpg") || ext.endsWith(".jpeg")) mimeType = "image/jpeg";
                else if (ext.endsWith(".txt")) mimeType = "text/plain";
                
                const uploadResult = await fileManager.uploadFile(filePath, {
                    mimeType,
                    displayName: filename,
                });
                geminiFileUri = uploadResult.file.uri;
                console.log(`[DocumentService] Production Standard: Uploaded ${filename} to Gemini File API. URI: ${geminiFileUri}`);

                await this.store.documents.updateOne(
                    { id: docId },
                    { $set: { geminiFileUri, geminiFileUploadedAt: Date.now() } } as any
                );
            } else {
                 console.log(`[DocumentService] Reusing active Gemini File API URI: ${geminiFileUri}`);
            }
            if (!geminiFileUri) throw new Error("Failed to secure Gemini File URI");
            return geminiFileUri;
        } catch (err) {
            console.error("[DocumentService] Gemini Cloud Persistence failed:", err);
            throw err;
        }
    }

    private async extractTextViaGeminiURI(geminiFileUri: string, mimeType = "application/pdf"): Promise<string> {
        try {
            const { GoogleGenerativeAI } = require("@google/generative-ai");
            const apiKey = process.env.GEMINI_API_KEY;
            const genAI = new GoogleGenerativeAI(apiKey);
            const model = genAI.getGenerativeModel({ model: "gemini-2.5-pro-preview-05-06" });
            
            const result = await model.generateContent([
                { fileData: { mimeType: "application/pdf", fileUri: geminiFileUri } },
                "你是一个精英级文档数据提取器。请精确提取该文档的所有原版文字内容、图表信息、排版结构，不要做总结，仅仅输出其原本的文字与数据即可。"
            ]);

            return result.response.text();
        } catch (err) {
            console.error("[DocumentService] Gemini OCR Fallback failed:", err);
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

        // Synchronous fallback parse
        let text = "";
        try {
            if (ext === ".pdf") {
                const dataBuffer = await fs.readFile(doc.storagePath);
                text = await extractPdfText(dataBuffer);
            } else if (ext === ".docx" || ext === ".doc") {
                const result = await mammoth.extractRawText({ path: doc.storagePath });
                text = result.value;
            } else if (ext === ".txt" || ext === ".md") {
                text = await fs.readFile(doc.storagePath, "utf-8");
            }

            if (text && text.trim().length > 0) {
                await fs.writeFile(txtPath, text, "utf-8").catch(err => console.error("Cache write failed:", err));
            }
        } catch (err) {
            console.error(`Failed to read document text for ${docId}:`, err);
        }

        // If text is still empty (scanned PDF / image-only), try Gemini OCR
        if (!text || text.trim().length < 50) {
            console.log(`[DocumentService] getDocumentText: text empty/short for ${doc.filename}, attempting Gemini OCR...`);
            try {
                // Ensure Gemini file URI is available (re-upload if needed)
                const geminiUri = await this.ensureGeminiFile(docId, doc.storagePath, doc.filename);
                const mimeMap: Record<string, string> = {
                    ".pdf": "application/pdf",
                    ".png": "image/png",
                    ".jpg": "image/jpeg",
                    ".jpeg": "image/jpeg",
                };
                text = await this.extractTextViaGeminiURI(geminiUri, mimeMap[ext] ?? "application/pdf");
                if (text && text.trim().length > 0) {
                    await fs.writeFile(txtPath, text, "utf-8").catch(err => console.error("Cache write failed:", err));
                    console.log(`[DocumentService] Gemini OCR succeeded for ${doc.filename}, ${text.length} chars`);
                }
            } catch (ocrErr) {
                console.error(`[DocumentService] Gemini OCR fallback failed for ${docId}:`, ocrErr);
            }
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

    async getDocumentGeminiUri(docId: string): Promise<string | undefined> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc || !doc.geminiFileUri) return undefined;

        // Verify if it has expired under the 48 hour limit bounds (47 hours logic)
        const isExpired = !doc.geminiFileUploadedAt || (Date.now() - doc.geminiFileUploadedAt > 169200000);
        if (isExpired) return undefined;
        
        return doc.geminiFileUri;
    }
}
