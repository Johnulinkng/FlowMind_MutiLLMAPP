import { GoogleGenAI } from "@google/genai";
import * as fsSync from "fs";
import * as fs from "node:fs/promises";
import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "path";
import { promisify } from "node:util";
import type {
    TranslationLayoutBlock,
    TranslationLayoutBlockKind,
    TranslationLayoutFontScale,
    TranslationLayoutPage,
    TranslationLayoutRotation,
    TranslationLayoutTextAlign,
} from "@flowmind/contracts";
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

export function getGeminiInlineTimeoutMs(): number {
    const parsed = Number(process.env.GEMINI_INLINE_TIMEOUT_MS || 45_000);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 45_000;
}

export function getGeminiLayoutTimeoutMs(): number {
    const parsed = Number(process.env.GEMINI_LAYOUT_TIMEOUT_MS || 90_000);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 90_000;
}

function getInlineMaxOutputTokens(): number {
    const parsed = Number(process.env.GEMINI_INLINE_MAX_OUTPUT_TOKENS || 16384);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 16384;
}

function getGeminiFileModel(): string {
    return process.env.GEMINI_FILE_MODEL || DEFAULT_GEMINI_FILE_MODEL;
}

const GEMINI_PDF_INLINE_LIMIT_BYTES = 50 * 1024 * 1024;
const GEMINI_OTHER_INLINE_LIMIT_BYTES = 100 * 1024 * 1024;

function shouldUseInlineTransport(fileSize?: number, mimeType?: string, promptLengthBytes: number = 0): boolean {
    const configured = (process.env.GEMINI_FILE_TRANSPORT || "").trim().toLowerCase();
    if (configured === "file" || configured === "upload") return false;
    if (configured === "inline" || configured === "nova-inline") return true;
    if (/novaiapi\.com/i.test(process.env.GEMINI_BASE_URL || "")) return true;

    if (fileSize !== undefined && mimeType) {
        const base64Size = Math.ceil(fileSize * 4 / 3);
        const limit = mimeType === "application/pdf" ? GEMINI_PDF_INLINE_LIMIT_BYTES : GEMINI_OTHER_INLINE_LIMIT_BYTES;
        if (base64Size + promptLengthBytes + 4096 < limit) {
            return true;
        }
    }
    return false;
}

export function isGeminiFileUploadAvailable(): boolean {
    return !shouldUseInlineTransport();
}

function extractTextFromGenerateContent(payload: any): string {
    const parts = payload?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
        .map((part: any) => typeof part?.text === "string" ? part.text : "")
        .join("")
        .trim();
}

async function buildInlinePart(localPath: string, filename: string) {
    const mimeType = getMimeType(filename);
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
        const timeoutMs = getGeminiInlineTimeoutMs();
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
                        generationConfig: buildGeminiOcrGenerationConfig()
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
                const error = new Error(`[GeminiFile] Inline generateContent failed ${response.status}: ${raw.slice(0, 1000)}`);
                Object.assign(error, { status: response.status, responseBody: raw.slice(0, 1000) });
                throw error;
            }

            const payload = JSON.parse(raw);
            const text = extractTextFromGenerateContent(payload);
            const usage = payload?.usageMetadata || {};
            console.log(
                `[GeminiFile] Inline extracted ${text.length} chars from ${filename} model=${model} mime=${inline.mimeType} `
                + `inputBytes=${Buffer.byteLength(inline.data, "base64")} promptTokens=${Number(usage.promptTokenCount || 0)} `
                + `candidateTokens=${Number(usage.candidatesTokenCount || 0)} thoughtsTokens=${Number(usage.thoughtsTokenCount || 0)} `
                + `totalTokens=${Number(usage.totalTokenCount || 0)} `
                + `cachedTokens=${Number(usage.cachedContentTokenCount || 0)} inferMs=${Date.now() - inferStartMs} totalMs=${Date.now() - totalStartMs}`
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
    prompt = "请逐字提取文档中的正文、字段、表格和图示文字，不总结、不省略，也不要猜测看不清的内容。Markdown 只用于真实的章节标题、列表和表格；不要用 # 模拟字号，也不要把页眉页脚、字段值、地址或仅因版面换行分开的正文标成标题。",
    options?: { cancellationCheck?: GeminiCancellationCheck }
): Promise<string> {
    const totalStartMs = Date.now();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");

    const mimeType = getMimeType(filename);
    const stat = await fs.stat(localPath);
    const promptLengthBytes = Buffer.byteLength(prompt, 'utf8');

    if (shouldUseInlineTransport(stat.size, mimeType, promptLengthBytes)) {
        return extractTextWithGeminiInline(localPath, filename, prompt, options);
    }

    const ai = new GoogleGenAI({
        apiKey,
        httpOptions: getGeminiHttpOptions()
    });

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
            config: buildGeminiOcrGenerationConfig(),
        });
        await throwIfCancelled(options?.cancellationCheck);
        const inferElapsedMs = Date.now() - inferStartMs;

        const text = response.text ?? "";
        const usage = (response as any).usageMetadata || {};
        const totalElapsedMs = Date.now() - totalStartMs;
        console.log(
            `[GeminiFile] Extracted ${text.length} chars from ${filename} model=${getGeminiFileModel()} inputBytes=${stat.size} `
            + `promptTokens=${Number(usage.promptTokenCount || 0)} candidateTokens=${Number(usage.candidatesTokenCount || 0)} `
            + `thoughtsTokens=${Number(usage.thoughtsTokenCount || 0)} `
            + `totalTokens=${Number(usage.totalTokenCount || 0)} cachedTokens=${Number(usage.cachedContentTokenCount || 0)} `
            + `inferMs=${inferElapsedMs} totalMs=${totalElapsedMs}`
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

export type GeminiBatchOcrInput = {
    id: string;
    localPath: string;
    filename: string;
};

type GeminiInlineBatchResponse = {
    rawText: string;
    inputBytes: number;
    model: string;
    usage: Record<string, unknown>;
    finishReason: string;
    elapsedMs: number;
};

function parseBatchOcrResponse(rawText: string, expectedIds: string[]): Record<string, string> {
    let text = rawText.trim();
    if (text.startsWith("```")) {
        const firstNewline = text.indexOf("\n");
        const closingFence = text.lastIndexOf("```");
        if (firstNewline >= 0 && closingFence > firstNewline) text = text.slice(firstNewline + 1, closingFence).trim();
    }
    const parsed = JSON.parse(text);
    const items = parsed?.items && typeof parsed.items === "object" && !Array.isArray(parsed.items)
        ? parsed.items as Record<string, unknown>
        : {};
    return Object.fromEntries(expectedIds.map(id => [id, typeof items[id] === "string" ? items[id]!.trim() : ""]));
}

async function runGeminiInlineBatch(
    inputs: GeminiBatchOcrInput[],
    instructionLines: string[],
    options?: {
        cancellationCheck?: GeminiCancellationCheck;
        responseSchema?: Record<string, unknown>;
        timeoutMs?: number;
    },
): Promise<GeminiInlineBatchResponse> {
    const totalStartMs = Date.now();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("[GeminiFile] GEMINI_API_KEY not configured");
    await throwIfCancelled(options?.cancellationCheck);

    const inlineInputs = await Promise.all(inputs.map(async input => ({
        input,
        inline: await buildInlinePart(input.localPath, input.filename),
    })));
    const inputBytes = inlineInputs.reduce((sum, item) => sum + Buffer.byteLength(item.inline.data, "base64"), 0);
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs || getGeminiInlineTimeoutMs();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const model = getGeminiFileModel();
    const url = `${getGeminiBaseUrl()}/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    try {
        const parts: any[] = [{
            text: instructionLines.join("\n"),
        }];
        for (const item of inlineInputs) {
            parts.push({ text: `[OBJECT ${item.input.id}]` });
            parts.push({ inlineData: { mimeType: item.inline.mimeType, data: item.inline.data } });
        }
        await throwIfCancelled(options?.cancellationCheck);
        let response: Response;
        try {
            response = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contents: [{ role: "user", parts }],
                    generationConfig: {
                        ...buildGeminiOcrGenerationConfig(),
                        responseMimeType: "application/json",
                        ...(options?.responseSchema ? { responseSchema: options.responseSchema } : {}),
                    },
                }),
                signal: controller.signal,
            });
        } catch (error: any) {
            if (error?.name === "AbortError") {
                throw new Error(`[GeminiFile] Batch inline generateContent timed out after ${timeoutMs}ms`);
            }
            throw error;
        }
        const raw = await response.text();
        if (!response.ok) {
            const error = new Error(`[GeminiFile] Batch inline generateContent failed ${response.status}: ${raw.slice(0, 1000)}`);
            Object.assign(error, { status: response.status, responseBody: raw.slice(0, 1000) });
            throw error;
        }
        const payload = JSON.parse(raw);
        const finishReason = String(payload?.candidates?.[0]?.finishReason || "");
        if (finishReason && finishReason !== "STOP") {
            const error = new Error(
                `[GeminiFile] Batch inline generation ended with finishReason=${finishReason}`,
            );
            Object.assign(error, { finishReason });
            throw error;
        }
        return {
            rawText: extractTextFromGenerateContent(payload),
            inputBytes,
            model,
            usage: payload?.usageMetadata || {},
            finishReason,
            elapsedMs: Date.now() - totalStartMs,
        };
    } finally {
        clearTimeout(timeout);
        await Promise.all(inlineInputs.map(item => item.inline.cleanup()));
    }
}

/** Sends a small group of independent graphic objects in one Gemini request. */
export async function extractTextWithGeminiBatch(
    inputs: GeminiBatchOcrInput[],
    prompt: string,
    options?: { cancellationCheck?: GeminiCancellationCheck },
): Promise<Record<string, string>> {
    if (inputs.length === 0) return {};
    const response = await runGeminiInlineBatch(inputs, [
        prompt,
        `You are receiving ${inputs.length} independent graphic objects. Transcribe each object independently.`,
        `Return JSON only: {"items":{${inputs.map(input => `"${input.id}":"exact transcription or empty string"`).join(",")}}}.`,
        "Do not merge text between objects and do not omit any requested id.",
    ], options);
    const result = parseBatchOcrResponse(response.rawText, inputs.map(input => input.id));
    console.log(
        `[GeminiFile] Batch inline extracted objects=${inputs.length} nonEmpty=${Object.values(result).filter(Boolean).length} `
        + `model=${response.model} inputBytes=${response.inputBytes} promptTokens=${Number(response.usage.promptTokenCount || 0)} `
        + `candidateTokens=${Number(response.usage.candidatesTokenCount || 0)} thoughtsTokens=${Number(response.usage.thoughtsTokenCount || 0)} `
        + `totalTokens=${Number(response.usage.totalTokenCount || 0)} totalMs=${response.elapsedMs}`
    );
    return result;
}

const LAYOUT_BLOCK_KINDS = new Set<TranslationLayoutBlockKind>([
    "title",
    "heading",
    "paragraph",
    "list",
    "table",
    "figure_text",
    "formula",
    "figure",
    "barcode",
    "header",
    "footer",
    "other",
]);
const LAYOUT_FONT_SCALES = new Set<TranslationLayoutFontScale>(["xs", "sm", "md", "lg", "xl"]);
const LAYOUT_TEXT_ALIGNS = new Set<TranslationLayoutTextAlign>(["left", "center", "right"]);
const LAYOUT_ROTATIONS = new Set<TranslationLayoutRotation>([0, 90, 180, 270]);

function buildLayoutResponseSchema(pageCount: number): Record<string, unknown> {
    return {
        type: "OBJECT",
        required: ["pages"],
        properties: {
            pages: {
                type: "ARRAY",
                minItems: pageCount,
                maxItems: pageCount,
                items: {
                    type: "OBJECT",
                    required: ["id", "blocks"],
                    properties: {
                        id: { type: "STRING" },
                        blocks: {
                            type: "ARRAY",
                            items: {
                                type: "OBJECT",
                                required: [
                                    "kind",
                                    "text",
                                    "box2d",
                                    "rotation",
                                    "readingOrder",
                                    "translate",
                                ],
                                properties: {
                                    kind: {
                                        type: "STRING",
                                        enum: [...LAYOUT_BLOCK_KINDS],
                                    },
                                    text: { type: "STRING" },
                                    box2d: {
                                        type: "ARRAY",
                                        minItems: 4,
                                        maxItems: 4,
                                        items: { type: "INTEGER" },
                                    },
                                    rotation: {
                                        type: "INTEGER",
                                        minimum: 0,
                                        maximum: 270,
                                    },
                                    readingOrder: { type: "INTEGER" },
                                    translate: { type: "BOOLEAN" },
                                    tableCell: {
                                        type: "OBJECT",
                                        required: ["tableId", "rowIndex", "columnIndex", "rowSpan", "columnSpan"],
                                        properties: {
                                            tableId: { type: "STRING" },
                                            rowIndex: { type: "INTEGER", minimum: 0 },
                                            columnIndex: { type: "INTEGER", minimum: 0 },
                                            rowSpan: { type: "INTEGER", minimum: 1 },
                                            columnSpan: { type: "INTEGER", minimum: 1 },
                                        },
                                    },
                                    style: {
                                        type: "OBJECT",
                                        properties: {
                                            bold: { type: "BOOLEAN" },
                                            italic: { type: "BOOLEAN" },
                                            fontScale: {
                                                type: "STRING",
                                                enum: [...LAYOUT_FONT_SCALES],
                                            },
                                            align: {
                                                type: "STRING",
                                                enum: [...LAYOUT_TEXT_ALIGNS],
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    };
}

function clampLayoutCoordinate(value: unknown): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    return Math.max(0, Math.min(1000, Math.round(parsed)));
}

export function normalizeLayoutBlock(raw: any, inputId: string, index: number): TranslationLayoutBlock | null {
    const rawBox = Array.isArray(raw?.box2d) ? raw.box2d : Array.isArray(raw?.box_2d) ? raw.box_2d : [];
    if (rawBox.length !== 4) return null;
    const box2d = rawBox.map(clampLayoutCoordinate) as [number, number, number, number];
    if (box2d[2] <= box2d[0] || box2d[3] <= box2d[1]) return null;

    const kind = LAYOUT_BLOCK_KINDS.has(raw?.kind) ? raw.kind as TranslationLayoutBlockKind : "other";
    const rotationValue = Number(raw?.rotation);
    const rotation = LAYOUT_ROTATIONS.has(rotationValue as TranslationLayoutRotation)
        ? rotationValue as TranslationLayoutRotation
        : 0;
    const fontScale = LAYOUT_FONT_SCALES.has(raw?.style?.fontScale)
        ? raw.style.fontScale as TranslationLayoutFontScale
        : undefined;
    const align = LAYOUT_TEXT_ALIGNS.has(raw?.style?.align)
        ? raw.style.align as TranslationLayoutTextAlign
        : undefined;
    const text = typeof raw?.text === "string" ? raw.text.trim() : "";
    const nonTranslatableKind = kind === "figure"
        || kind === "barcode"
        || kind === "formula";
    const rawTableCell = kind === "table" && raw?.tableCell && typeof raw.tableCell === "object"
        ? raw.tableCell
        : undefined;
    const tableId = typeof rawTableCell?.tableId === "string" ? rawTableCell.tableId.trim() : "";
    const tableCell = tableId
        ? {
            tableId,
            rowIndex: Math.max(0, Math.floor(Number(rawTableCell.rowIndex) || 0)),
            columnIndex: Math.max(0, Math.floor(Number(rawTableCell.columnIndex) || 0)),
            rowSpan: Math.max(1, Math.floor(Number(rawTableCell.rowSpan) || 1)),
            columnSpan: Math.max(1, Math.floor(Number(rawTableCell.columnSpan) || 1)),
        }
        : undefined;

    return {
        id: `${inputId}-block-${String(index + 1).padStart(3, "0")}`,
        kind,
        text,
        box2d,
        rotation,
        readingOrder: Number.isFinite(Number(raw?.readingOrder)) ? Number(raw.readingOrder) : index,
        translate: typeof raw?.translate === "boolean" ? raw.translate && !nonTranslatableKind : !nonTranslatableKind && Boolean(text),
        ...(tableCell ? { tableCell } : {}),
        style: {
            ...(typeof raw?.style?.bold === "boolean" ? { bold: raw.style.bold } : {}),
            ...(typeof raw?.style?.italic === "boolean" ? { italic: raw.style.italic } : {}),
            ...(fontScale ? { fontScale } : {}),
            ...(align ? { align } : {}),
        },
    };
}

function hasBracketedPatentParagraphMarker(text: string): boolean {
    const trimmed = text.trim();
    const pairs: Array<[string, string]> = [["[", "]"], ["【", "】"], ["(", ")"], ["（", "）"]];
    for (const [open, close] of pairs) {
        if (!trimmed.startsWith(open)) continue;
        const end = trimmed.indexOf(close, open.length);
        if (end <= open.length || end > 8) continue;
        const marker = trimmed.slice(open.length, end);
        if (marker.length >= 3 && marker.length <= 6 && Array.from(marker).every(character => character >= "0" && character <= "9")) {
            return true;
        }
    }
    return false;
}

export function mergeLogicalLayoutTextBlocks(blocks: TranslationLayoutBlock[]): TranslationLayoutBlock[] {
    const merged: TranslationLayoutBlock[] = [];
    for (const block of blocks) {
        const previous = merged[merged.length - 1];
        if (!previous) {
            merged.push(block);
            continue;
        }
        const mergeableKind = block.kind === "list" || block.kind === "paragraph";
        const sameTextFlow = mergeableKind
            && previous.kind === block.kind
            && previous.rotation === 0
            && block.rotation === 0;
        const verticalGap = block.box2d[0] - previous.box2d[2];
        const adjacent = verticalGap >= -4 && verticalGap <= 36;
        const indentedContinuation = block.box2d[1] >= previous.box2d[1] + 20;
        const numberedParagraphContinuation = block.kind === "paragraph"
            && hasBracketedPatentParagraphMarker(previous.text)
            && !hasBracketedPatentParagraphMarker(block.text);
        if (!sameTextFlow || !adjacent || (!indentedContinuation && !numberedParagraphContinuation)) {
            merged.push(block);
            continue;
        }
        merged[merged.length - 1] = {
            ...previous,
            text: `${previous.text}\n${block.text}`,
            box2d: [
                Math.min(previous.box2d[0], block.box2d[0]),
                Math.min(previous.box2d[1], block.box2d[1]),
                Math.max(previous.box2d[2], block.box2d[2]),
                Math.max(previous.box2d[3], block.box2d[3]),
            ],
            translate: previous.translate || block.translate,
        };
    }
    return merged;
}

function parseLayoutBatchOcrResponse(rawText: string, expectedIds: string[]): Record<string, TranslationLayoutPage> {
    let text = rawText.trim();
    if (text.startsWith("```")) {
        const firstNewline = text.indexOf("\n");
        const closingFence = text.lastIndexOf("```");
        if (firstNewline >= 0 && closingFence > firstNewline) text = text.slice(firstNewline + 1, closingFence).trim();
    }
    const parsed = JSON.parse(text);
    const pages = Array.isArray(parsed?.pages) ? parsed.pages : [];
    const pagesById = new Map<string, any>();
    for (const page of pages) {
        const id = typeof page?.id === "string" ? page.id.trim() : "";
        if (id && !pagesById.has(id)) pagesById.set(id, page);
    }

    return Object.fromEntries(expectedIds.map((id, expectedIndex) => {
        const rawPage = pagesById.get(id);
        if (!rawPage) throw new Error(`[GeminiFile] Layout OCR response omitted ${id}`);
        const normalizedBlocks = Array.isArray(rawPage.blocks)
            ? rawPage.blocks
                .map((block: any, index: number) => normalizeLayoutBlock(block, id, index))
                .filter((block: TranslationLayoutBlock | null): block is TranslationLayoutBlock => Boolean(block))
                .sort((left: TranslationLayoutBlock, right: TranslationLayoutBlock) => left.readingOrder - right.readingOrder)
            : [];
        const blocks = mergeLogicalLayoutTextBlocks(normalizedBlocks);
        if (blocks.length === 0) throw new Error(`[GeminiFile] Layout OCR response contained no blocks for ${id}`);
        const pageNumberMatch = id.match(/(\d+)$/);
        const pageNumber = pageNumberMatch ? Number(pageNumberMatch[1]) : expectedIndex + 1;
        return [id, {
            pageNumber,
            width: 1000,
            height: 1000,
            blocks,
        } satisfies TranslationLayoutPage];
    }));
}

export async function extractLayoutWithGeminiBatch(
    inputs: GeminiBatchOcrInput[],
    prompt: string,
    options?: { cancellationCheck?: GeminiCancellationCheck },
): Promise<Record<string, TranslationLayoutPage>> {
    if (inputs.length === 0) return {};
    const response = await runGeminiInlineBatch(inputs, [
        prompt,
        `You are receiving ${inputs.length} independent scanned pages with ids: ${inputs.map(input => input.id).join(", ")}.`,
        "Analyze every page independently and return each supplied id exactly once. Do not copy a block from one page into another.",
    ], {
        ...options,
        responseSchema: buildLayoutResponseSchema(inputs.length),
        timeoutMs: getGeminiLayoutTimeoutMs(),
    });
    const result = parseLayoutBatchOcrResponse(response.rawText, inputs.map(input => input.id));
    console.log(
        `[GeminiFile] Layout batch extracted pages=${inputs.length} blocks=${Object.values(result).reduce((sum, page) => sum + page.blocks.length, 0)} `
        + `model=${response.model} inputBytes=${response.inputBytes} promptTokens=${Number(response.usage.promptTokenCount || 0)} `
        + `candidateTokens=${Number(response.usage.candidatesTokenCount || 0)} thoughtsTokens=${Number(response.usage.thoughtsTokenCount || 0)} `
        + `totalTokens=${Number(response.usage.totalTokenCount || 0)} finishReason=${response.finishReason || "unknown"} `
        + `totalMs=${response.elapsedMs}`
    );
    return result;
}

export function buildGeminiOcrGenerationConfig() {
    const rawThinkingBudget = process.env.GEMINI_OCR_THINKING_BUDGET;
    const normalizedThinkingBudget = rawThinkingBudget?.trim().toLowerCase();
    const configuredThinkingBudget = Number(normalizedThinkingBudget);
    const thinkingBudget = normalizedThinkingBudget === "auto"
        ? undefined
        : Number.isInteger(configuredThinkingBudget) && configuredThinkingBudget >= 0
            ? configuredThinkingBudget
            : 0;
    return {
        temperature: 0,
        maxOutputTokens: getInlineMaxOutputTokens(),
        ...(Number.isInteger(thinkingBudget) && Number(thinkingBudget) >= 0
            ? { thinkingConfig: { thinkingBudget: Number(thinkingBudget) } }
            : {}),
    };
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
