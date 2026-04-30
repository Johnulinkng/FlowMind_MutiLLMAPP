import { GoogleGenAI } from "@google/genai";
import * as fsSync from "fs";
import * as path from "path";
import { DocumentProcessingCancelledError } from "./ark-file";

/** Model used for all Gemini File API operations */
const GEMINI_FILE_MODEL = "gemini-3.1-pro-preview";

const MIME_MAP: Record<string, string> = {
    ".pdf":  "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc":  "application/msword",
    ".png":  "image/png",
    ".jpg":  "image/jpeg",
    ".jpeg": "image/jpeg",
    ".txt":  "text/plain",
    ".md":   "text/plain",
};

export type GeminiCancellationCheck = () => Promise<boolean>;

async function throwIfCancelled(cancellationCheck?: GeminiCancellationCheck): Promise<void> {
    if (!cancellationCheck) return;
    if (await cancellationCheck()) {
        throw new DocumentProcessingCancelledError("[GeminiFile] Document processing cancelled");
    }
}

export function getMimeType(filename: string): string {
    const ext = path.extname(filename).toLowerCase();
    return MIME_MAP[ext] ?? "application/octet-stream";
}

/**
 * Upload a local file to Gemini File API and wait until ACTIVE.
 * Returns the active file object (with .uri and .name).
 */
async function uploadAndWait(
    ai: GoogleGenAI,
    localPath: string,
    mimeType: string,
    displayName: string,
    options?: { cancellationCheck?: GeminiCancellationCheck }
) {
    await throwIfCancelled(options?.cancellationCheck);
    const fileBuffer = fsSync.readFileSync(localPath);

    const uploaded = await ai.files.upload({
        file: new Blob([fileBuffer], { type: mimeType }),
        config: { displayName, mimeType },
    });

    console.log(`[GeminiFile] Uploaded: ${displayName} → name=${uploaded.name} uri=${uploaded.uri}`);

    // Poll until ACTIVE (max 60s)
    const MAX_WAIT_MS = 60_000;
    const POLL_MS = 2_000;
    const start = Date.now();

    while (Date.now() - start < MAX_WAIT_MS) {
        await throwIfCancelled(options?.cancellationCheck);
        const file = await ai.files.get({ name: uploaded.name! });
        if (file.state === "ACTIVE") return file;
        if (file.state === "FAILED") throw new Error(`[GeminiFile] File processing FAILED: ${uploaded.name}`);
        await new Promise(r => setTimeout(r, POLL_MS));
    }

    throw new Error(`[GeminiFile] Timeout waiting for ACTIVE: ${uploaded.name}`);
}

/**
 * Full pipeline: upload → wait ACTIVE → extract text → delete.
 * Used for PDF, DOCX, images — anything that needs Gemini to read.
 */
export async function extractTextWithGemini(
    localPath: string,
    filename: string,
    prompt = "你是一个精英级文档数据提取器。请精确提取该文档的所有原版文字内容、图表信息、排版结构。请务必使用 Markdown 格式完美还原文档的版式。由于输出长度限制，如果文档很长未能一次提取完，请在回答末尾明确添加 [CONTINUE] 标记；如果确信已经到达了文档最后页的绝对末尾，请添加 [END] 标记。请不要做任何额外的总结或废话，只输出原始正文与标记。",
    options?: { cancellationCheck?: GeminiCancellationCheck }
): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");

    const ai = new GoogleGenAI({ apiKey });
    const mimeType = getMimeType(filename);

    const activeFile = await uploadAndWait(ai, localPath, mimeType, filename, options);

    let fullText = "";
    let hasMore = true;
    let iteration = 0;
    let lastChunk = "";

    try {
        while (hasMore && iteration < 15) {
            iteration++;
            await throwIfCancelled(options?.cancellationCheck);
            
            const stepPrompt = iteration === 1 
                ? prompt 
                : `请继续提取该文档剩余的内容。请精准接续上次提取的最后一段话，不要重复、也不要漏掉文字。\n\n上次提取的最后部分是：“${lastChunk.slice(-300)}”。\n\n接续提取时，如果你输出到了你的字数限制但文档还有剩余，请在末尾加上 [CONTINUE]；如果已经提取到了整篇文档的绝对末尾，请在末尾加上 [END]。只输出接续的正文和标记，不要多余的解释。`;

            const response = await ai.models.generateContent({
                model: GEMINI_FILE_MODEL,
                contents: [
                    {
                        role: "user",
                        parts: [
                            { fileData: { fileUri: activeFile.uri!, mimeType } },
                            { text: stepPrompt },
                        ],
                    },
                ],
            });

            let text = response.text ?? "";
            
            if (text.includes("[END]")) {
                text = text.replace("[END]", "").trim();
                hasMore = false;
            } else if (text.includes("[CONTINUE]")) {
                text = text.replace("[CONTINUE]", "").trim();
                hasMore = true;
            } else {
                // Failsafe: if neither tag is provided but text is reasonably long, assume there might be more. 
                // Wait, if it didn't provide [END], we assume we need to continue unless it's really short.
                hasMore = text.length > 5000;
            }

            fullText += text + "\n\n";
            lastChunk = text;
            
            console.log(`[GeminiFile] Chunk ${iteration} extracted ${text.length} chars from ${filename}`);
        }
        
        console.log(`[GeminiFile] Total extraction finished: ${fullText.length} chars from ${filename} in ${iteration} iterations.`);
        return fullText.trim();
    } finally {
        try {
            await ai.files.delete({ name: activeFile.name! });
        } catch (err) {
            console.warn(`[GeminiFile] Failed to delete remote file ${activeFile.name}:`, err);
        }
    }
}

/**
 * Upload file to Gemini File API for real-time model inference.
 * Returns the active file reference — does NOT extract text or delete.
 * Caller is responsible for cleanup via deleteGeminiFile().
 */
export async function uploadToGemini(
    localPath: string,
    filename: string
): Promise<{ uri: string; name: string; mimeType: string }> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");

    const ai = new GoogleGenAI({ apiKey });
    const mimeType = getMimeType(filename);

    const activeFile = await uploadAndWait(ai, localPath, mimeType, filename);
    console.log(`[GeminiFile] uploadToGemini ready: ${filename} → uri=${activeFile.uri}`);

    return { uri: activeFile.uri!, name: activeFile.name!, mimeType };
}

/**
 * Delete a previously uploaded Gemini file. Fire-and-forget safe.
 */
export async function deleteGeminiFile(fileName: string): Promise<void> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return;
    const ai = new GoogleGenAI({ apiKey });
    try {
        await ai.files.delete({ name: fileName });
        console.log(`[GeminiFile] Deleted remote file: ${fileName}`);
    } catch (err) {
        console.warn(`[GeminiFile] Failed to delete ${fileName}:`, err);
    }
}
