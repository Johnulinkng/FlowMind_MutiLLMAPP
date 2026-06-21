import { GoogleGenAI } from "@google/genai";
import * as fsSync from "fs";
import * as fs from "node:fs/promises";
import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "path";
import { promisify } from "node:util";
import { DocumentProcessingCancelledError } from "./ark-file";
import { globalSubprocessLimiter } from "../../common/subprocess-limiter";

/** Model used for all Gemini File API operations */
const DEFAULT_GEMINI_FILE_MODEL = "gemini-2.5-flash";
const execFileAsync = promisify(execFile);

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

function trimTrailingSlash(value: string): string {
    return value.replace(/\/+$/, "");
}

function getGeminiBaseUrl(): string {
    return trimTrailingSlash(process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com");
}

function getGeminiHttpOptions() {
    return process.env.GEMINI_BASE_URL ? { baseUrl: getGeminiBaseUrl() } : undefined;
}

function getInlineTimeoutMs(): number {
    const parsed = Number(process.env.GEMINI_INLINE_TIMEOUT_MS || 120_000);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

function getInlinePdfDpi(): number {
    const parsed = Number(process.env.GEMINI_INLINE_PDF_DPI || 96);
    if (!Number.isFinite(parsed)) return 96;
    return Math.max(60, Math.min(200, Math.floor(parsed)));
}

function getInlineMaxOutputTokens(): number {
    const parsed = Number(process.env.GEMINI_INLINE_MAX_OUTPUT_TOKENS || 8192);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 8192;
}

function getGeminiFileModel(): string {
    return process.env.GEMINI_FILE_MODEL || DEFAULT_GEMINI_FILE_MODEL;
}

function shouldUseInlineTransport(): boolean {
    const configured = (process.env.GEMINI_FILE_TRANSPORT || "").trim().toLowerCase();
    if (configured === "file" || configured === "upload") return false;
    if (configured === "inline" || configured === "nova-inline") return true;
    return /novaiapi\.com/i.test(process.env.GEMINI_BASE_URL || "");
}

function extractTextFromGenerateContent(payload: any): string {
    const parts = payload?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
        .map((part: any) => typeof part?.text === "string" ? part.text : "")
        .join("")
        .trim();
}

async function renderPdfFirstPageToPng(localPath: string): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "flowmind-gemini-inline-"));
    const outputPrefix = path.join(tempDir, "page");
    try {
        await globalSubprocessLimiter.run("pdftoppm", () =>
            execFileAsync(
                "pdftoppm",
                ["-f", "1", "-l", "1", "-png", "-r", String(getInlinePdfDpi()), "-singlefile", localPath, outputPrefix],
                { windowsHide: true, timeout: 45_000, maxBuffer: 10 * 1024 * 1024 }
            )
        );
        const filePath = `${outputPrefix}.png`;
        await fs.access(filePath);
        return {
            filePath,
            cleanup: () => fs.rm(tempDir, { recursive: true, force: true })
        };
    } catch (err) {
        await fs.rm(tempDir, { recursive: true, force: true });
        throw err;
    }
}

async function buildInlinePart(localPath: string, filename: string) {
    const mimeType = getMimeType(filename);
    if (mimeType === "application/pdf") {
        const rendered = await renderPdfFirstPageToPng(localPath);
        const buffer = await fs.readFile(rendered.filePath);
        return {
            mimeType: "image/png",
            data: buffer.toString("base64"),
            cleanup: rendered.cleanup
        };
    }

    const buffer = await fs.readFile(localPath);
    return {
        mimeType,
        data: buffer.toString("base64"),
        cleanup: async () => {}
    };
}

async function extractTextWithGeminiInline(
    localPath: string,
    filename: string,
    prompt: string,
    options?: { cancellationCheck?: GeminiCancellationCheck }
): Promise<string> {
    const totalStartMs = Date.now();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");

    await throwIfCancelled(options?.cancellationCheck);
    const inline = await buildInlinePart(localPath, filename);
    try {
        await throwIfCancelled(options?.cancellationCheck);
        const controller = new AbortController();
        const timeoutMs = getInlineTimeoutMs();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        const model = getGeminiFileModel();
        const url = `${getGeminiBaseUrl()}/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const inferStartMs = Date.now();
        try {
            let response: Response;
            try {
                response = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        contents: [
                            {
                                role: "user",
                                parts: [
                                    { inlineData: { mimeType: inline.mimeType, data: inline.data } },
                                    { text: prompt },
                                ],
                            },
                        ],
                        generationConfig: {
                            temperature: 0,
                            maxOutputTokens: getInlineMaxOutputTokens()
                        }
                    }),
                    signal: controller.signal
                });
            } catch (err: any) {
                if (err?.name === "AbortError") {
                    throw new Error(`[GeminiFile] Inline generateContent timed out after ${timeoutMs}ms for ${filename}`);
                }
                throw err;
            }

            const raw = await response.text();
            if (!response.ok) {
                throw new Error(`[GeminiFile] Inline generateContent failed ${response.status}: ${raw.slice(0, 1000)}`);
            }

            const text = extractTextFromGenerateContent(JSON.parse(raw));
            console.log(
                `[GeminiFile] Inline extracted ${text.length} chars from ${filename} model=${model} mime=${inline.mimeType} inferMs=${Date.now() - inferStartMs} totalMs=${Date.now() - totalStartMs}`
            );
            return text;
        } finally {
            clearTimeout(timeout);
        }
    } finally {
        await inline.cleanup();
    }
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
    const uploadStartMs = Date.now();
    await throwIfCancelled(options?.cancellationCheck);
    const fileBuffer = fsSync.readFileSync(localPath);

    const uploaded = await ai.files.upload({
        file: new Blob([fileBuffer], { type: mimeType }),
        config: { displayName, mimeType },
    });
    const uploadElapsedMs = Date.now() - uploadStartMs;

    console.log(
        `[GeminiFile] Uploaded: ${displayName} → name=${uploaded.name} uri=${uploaded.uri} uploadMs=${uploadElapsedMs}`
    );

    // Poll until ACTIVE (max 60s)
    const MAX_WAIT_MS = 60_000;
    const POLL_MS = 2_000;
    const start = Date.now();

    while (Date.now() - start < MAX_WAIT_MS) {
        await throwIfCancelled(options?.cancellationCheck);
        const file = await ai.files.get({ name: uploaded.name! });
        if (file.state === "ACTIVE") {
            const activeWaitMs = Date.now() - start;
            console.log(`[GeminiFile] File ACTIVE: ${displayName} activeWaitMs=${activeWaitMs}`);
            return file;
        }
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
    prompt = "你是一个精英级文档数据提取器。请精确提取该文档的所有原版文字内容、图表信息、排版结构。请务必使用 Markdown 格式（例如标题层级、列表、加粗等）完美还原文档的版式。不要做任何总结、省略或改变原意，仅仅输出格式化后的原始正文与数据即可。",
    options?: { cancellationCheck?: GeminiCancellationCheck }
): Promise<string> {
    const totalStartMs = Date.now();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");

    if (shouldUseInlineTransport()) {
        return extractTextWithGeminiInline(localPath, filename, prompt, options);
    }

    const ai = new GoogleGenAI({
        apiKey,
        httpOptions: getGeminiHttpOptions()
    });
    const mimeType = getMimeType(filename);

    const activeFile = await uploadAndWait(ai, localPath, mimeType, filename, options);

    try {
        await throwIfCancelled(options?.cancellationCheck);
        const inferStartMs = Date.now();
        const response = await ai.models.generateContent({
            model: getGeminiFileModel(),
            contents: [
                {
                    role: "user",
                    parts: [
                        { fileData: { fileUri: activeFile.uri!, mimeType } },
                        { text: prompt },
                    ],
                },
            ],
        });
        await throwIfCancelled(options?.cancellationCheck);
        const inferElapsedMs = Date.now() - inferStartMs;

        const text = response.text ?? "";
        const totalElapsedMs = Date.now() - totalStartMs;
        console.log(
            `[GeminiFile] Extracted ${text.length} chars from ${filename} model=${getGeminiFileModel()} inferMs=${inferElapsedMs} totalMs=${totalElapsedMs}`
        );
        return text;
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
    if (shouldUseInlineTransport()) {
        throw new Error("[GeminiFile] Gemini File upload is not available for inline transport");
    }

    const ai = new GoogleGenAI({
        apiKey,
        httpOptions: getGeminiHttpOptions()
    });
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
    const ai = new GoogleGenAI({
        apiKey,
        httpOptions: getGeminiHttpOptions()
    });
    try {
        await ai.files.delete({ name: fileName });
        console.log(`[GeminiFile] Deleted remote file: ${fileName}`);
    } catch (err) {
        console.warn(`[GeminiFile] Failed to delete ${fileName}:`, err);
    }
}
