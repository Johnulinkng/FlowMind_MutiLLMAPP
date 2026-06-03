"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMimeType = getMimeType;
exports.extractTextWithGemini = extractTextWithGemini;
exports.uploadToGemini = uploadToGemini;
exports.deleteGeminiFile = deleteGeminiFile;
const genai_1 = require("@google/genai");
const fsSync = require("fs");
const path = require("path");
const ark_file_1 = require("./ark-file");
/** Model used for all Gemini File API operations */
const GEMINI_FILE_MODEL = "gemini-3.1-flash-lite-preview";
const MIME_MAP = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".txt": "text/plain",
    ".md": "text/plain",
};
async function throwIfCancelled(cancellationCheck) {
    if (!cancellationCheck)
        return;
    if (await cancellationCheck()) {
        throw new ark_file_1.DocumentProcessingCancelledError("[GeminiFile] Document processing cancelled");
    }
}
function getMimeType(filename) {
    const ext = path.extname(filename).toLowerCase();
    return MIME_MAP[ext] ?? "application/octet-stream";
}
/**
 * Upload a local file to Gemini File API and wait until ACTIVE.
 * Returns the active file object (with .uri and .name).
 */
async function uploadAndWait(ai, localPath, mimeType, displayName, options) {
    const uploadStartMs = Date.now();
    await throwIfCancelled(options?.cancellationCheck);
    const fileBuffer = fsSync.readFileSync(localPath);
    const uploaded = await ai.files.upload({
        file: new Blob([fileBuffer], { type: mimeType }),
        config: { displayName, mimeType },
    });
    const uploadElapsedMs = Date.now() - uploadStartMs;
    console.log(`[GeminiFile] Uploaded: ${displayName} → name=${uploaded.name} uri=${uploaded.uri} uploadMs=${uploadElapsedMs}`);
    // Poll until ACTIVE (max 60s)
    const MAX_WAIT_MS = 60_000;
    const POLL_MS = 2_000;
    const start = Date.now();
    while (Date.now() - start < MAX_WAIT_MS) {
        await throwIfCancelled(options?.cancellationCheck);
        const file = await ai.files.get({ name: uploaded.name });
        if (file.state === "ACTIVE") {
            const activeWaitMs = Date.now() - start;
            console.log(`[GeminiFile] File ACTIVE: ${displayName} activeWaitMs=${activeWaitMs}`);
            return file;
        }
        if (file.state === "FAILED")
            throw new Error(`[GeminiFile] File processing FAILED: ${uploaded.name}`);
        await new Promise(r => setTimeout(r, POLL_MS));
    }
    throw new Error(`[GeminiFile] Timeout waiting for ACTIVE: ${uploaded.name}`);
}
/**
 * Full pipeline: upload → wait ACTIVE → extract text → delete.
 * Used for PDF, DOCX, images — anything that needs Gemini to read.
 */
async function extractTextWithGemini(localPath, filename, prompt = "你是一个精英级文档数据提取器。请精确提取该文档的所有原版文字内容、图表信息、排版结构。请务必使用 Markdown 格式（例如标题层级、列表、加粗等）完美还原文档的版式。不要做任何总结、省略或改变原意，仅仅输出格式化后的原始正文与数据即可。", options) {
    const totalStartMs = Date.now();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey)
        throw new Error("[GeminiFile] GEMINI_API_KEY not configured");
    const ai = new genai_1.GoogleGenAI({
        apiKey,
        httpOptions: process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : undefined
    });
    const mimeType = getMimeType(filename);
    const activeFile = await uploadAndWait(ai, localPath, mimeType, filename, options);
    try {
        await throwIfCancelled(options?.cancellationCheck);
        const inferStartMs = Date.now();
        const response = await ai.models.generateContent({
            model: GEMINI_FILE_MODEL,
            contents: [
                {
                    role: "user",
                    parts: [
                        { fileData: { fileUri: activeFile.uri, mimeType } },
                        { text: prompt },
                    ],
                },
            ],
        });
        await throwIfCancelled(options?.cancellationCheck);
        const inferElapsedMs = Date.now() - inferStartMs;
        const text = response.text ?? "";
        const totalElapsedMs = Date.now() - totalStartMs;
        console.log(`[GeminiFile] Extracted ${text.length} chars from ${filename} model=${GEMINI_FILE_MODEL} inferMs=${inferElapsedMs} totalMs=${totalElapsedMs}`);
        return text;
    }
    finally {
        try {
            await ai.files.delete({ name: activeFile.name });
        }
        catch (err) {
            console.warn(`[GeminiFile] Failed to delete remote file ${activeFile.name}:`, err);
        }
    }
}
/**
 * Upload file to Gemini File API for real-time model inference.
 * Returns the active file reference — does NOT extract text or delete.
 * Caller is responsible for cleanup via deleteGeminiFile().
 */
async function uploadToGemini(localPath, filename) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey)
        throw new Error("[GeminiFile] GEMINI_API_KEY not configured");
    const ai = new genai_1.GoogleGenAI({
        apiKey,
        httpOptions: process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : undefined
    });
    const mimeType = getMimeType(filename);
    const activeFile = await uploadAndWait(ai, localPath, mimeType, filename);
    console.log(`[GeminiFile] uploadToGemini ready: ${filename} → uri=${activeFile.uri}`);
    return { uri: activeFile.uri, name: activeFile.name, mimeType };
}
/**
 * Delete a previously uploaded Gemini file. Fire-and-forget safe.
 */
async function deleteGeminiFile(fileName) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey)
        return;
    const ai = new genai_1.GoogleGenAI({
        apiKey,
        httpOptions: process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : undefined
    });
    try {
        await ai.files.delete({ name: fileName });
        console.log(`[GeminiFile] Deleted remote file: ${fileName}`);
    }
    catch (err) {
        console.warn(`[GeminiFile] Failed to delete ${fileName}:`, err);
    }
}
