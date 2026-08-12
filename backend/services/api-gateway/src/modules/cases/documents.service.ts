import { HttpException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import sharp = require("sharp");
import {
    StoreService,
    type ExtractedCaseField,
    type StoredCase,
    type StoredDocument,
    type StoredDocumentExtractedMeta,
    type StoredFileRegistry,
} from "../storage/store.service";
import { AgentClientService } from "../agent/agent.service";
import { DocumentProcessingCancelledError } from "./ark-file";
import * as mammoth from "mammoth";
import { forwardRef, Inject } from "@nestjs/common";
import { XMLParser } from "fast-xml-parser";
import { DocumentProcessor } from "./document.processor";
import { shouldQueueEmbeddingForUpload, type UploadIntent } from "./document-indexing-decision";
import {
    extractLayoutWithDocumentOcrBatch,
    extractTextWithDocumentOcr,
    extractTextWithDocumentOcrBatch,
    getDocumentOcrProvider,
} from "./ocr-provider";
import { ParserRouter, type ParseStrategy } from "./parser-router";
import type { ParseErrorByMode, ParseMode, ParseStatus, ParseStatusByMode } from "./parse-mode";
import { globalSubprocessLimiter } from "../../common/subprocess-limiter";
import { preferWorkspaceDocument } from "./document-catalog-quality";
import {
    resolveTranslationLayoutMediaGroup,
    resolveTranslationLayoutPageBand,
    type TranslationLayoutBlock,
    type TranslationLayoutBox,
    TranslationLayoutDocument,
    TranslationLayoutPage,
    type TranslationLayoutPageBand,
    TranslationSourceExtractionAudit,
} from "@flowmind/contracts";
import { assessCatalogSourceQuality } from "./catalog-source-quality";
import {
    buildTranslatedFigureOverlaySvg,
    buildTranslatedFigureCoverOverlaySvg,
    compositeTranslatedFigureOverlay,
    expandTranslatedFigureBlocksToDetectedCells,
    containsCjkText,
    dedupeTranslatedFigureBlocks,
    mergeCroppedFigureLayoutAudits,
    parseTesseractFigureTextLayout,
    resolveTranslatedFigureResidualCorrections,
    resolveTranslatedFigureNormalizationRotation,
    restoreTranslatedFigureLineArt,
} from "./translated-layout-image";
const DOCUMENT_READY_TIMEOUT_MS = 1_800_000;
const DOCUMENT_READY_POLL_MS = 1_000;
const PAGE_SEPARATOR_PREFIX = "<§§FM_PAGE";
const EXACT_PAGED_OCR_CONCURRENCY = Number(process.env.EXACT_PAGED_OCR_CONCURRENCY || 3);
const EXACT_PDF_OCR_BATCH_SIZE = Math.min(4, Math.max(2, Number(process.env.EXACT_PDF_OCR_BATCH_SIZE || 3)));
const EXACT_LAYOUT_OCR_BATCH_SIZE = Math.min(3, Math.max(1, Number(process.env.EXACT_LAYOUT_OCR_BATCH_SIZE || 1)));
const EXACT_LAYOUT_OCR_CONCURRENCY = Math.min(3, Math.max(1, Number(process.env.EXACT_LAYOUT_OCR_CONCURRENCY || 3)));
const EXACT_LAYOUT_OCR_RETRIES = Math.min(4, Math.max(2, Number(process.env.EXACT_LAYOUT_OCR_RETRIES || 2)));
const EXACT_LAYOUT_OCR_RECOVERY_RETRIES = Math.min(
    4,
    Math.max(2, Number(process.env.EXACT_LAYOUT_OCR_RECOVERY_RETRIES || 2)),
);
const EXACT_SCAN_BATCH_THRESHOLD = Math.min(1, Math.max(0.5, Number(process.env.EXACT_SCAN_BATCH_THRESHOLD || 0.8)));
const EXACT_PAGE_FAILED_PLACEHOLDER = "[PAGE_OCR_FAILED]";
export function resolveDocumentVisionFallbackConfig(env: NodeJS.ProcessEnv = process.env): {
    concurrency: number;
    attempts: number;
    budgetMs: number;
    transportFailureThreshold: number;
} {
    const finiteInteger = (value: string | undefined, fallback: number, minimum: number, maximum: number) => {
        const parsed = Number(value);
        return Number.isFinite(parsed)
            ? Math.min(maximum, Math.max(minimum, Math.floor(parsed)))
            : fallback;
    };
    return {
        concurrency: finiteInteger(env.DOCUMENT_VISION_FALLBACK_CONCURRENCY, 2, 1, 3),
        attempts: finiteInteger(env.DOCUMENT_VISION_FALLBACK_ATTEMPTS, 2, 1, 3),
        budgetMs: finiteInteger(env.DOCUMENT_VISION_FALLBACK_BUDGET_MS, 300_000, 30_000, 900_000),
        transportFailureThreshold: finiteInteger(
            env.DOCUMENT_VISION_FALLBACK_FAILURE_THRESHOLD,
            2,
            1,
            8,
        ),
    };
}

function isVisionTransportFailure(error: any): boolean {
    const status = errorHttpStatus(error);
    const code = String(error?.code || error?.cause?.code || "").toUpperCase();
    const name = String(error?.name || "").toLowerCase();
    const message = String(error?.message || error || "").toLowerCase();
    return name === "timeouterror"
        || code === "ETIMEDOUT"
        || code === "ECONNRESET"
        || message.includes("timeout")
        || message.includes("timed out")
        || status === 429
        || (status != null && status >= 500);
}
const WORKSPACE_DOCUMENT_LIST_LIMIT = 500;
const CATALOG_HEAD_CHARS = 30_000;
const CATALOG_TAIL_CHARS = 12_000;
const DOCUMENT_TEXT_CHUNK_CHARS = 500_000;
const OFFICE_GRAPHICS_OCR_CONCURRENCY = Math.max(1, Number(process.env.OFFICE_GRAPHICS_OCR_CONCURRENCY || 3));
const OFFICE_GRAPHICS_OCR_BATCH_SIZE = Math.min(4, Math.max(1, Number(process.env.OFFICE_GRAPHICS_OCR_BATCH_SIZE || 3)));
const OFFICE_GRAPHICS_OCR_MIN_BYTES = Math.max(0, Number(process.env.OFFICE_GRAPHICS_OCR_MIN_BYTES || 4096));
const OFFICE_GRAPHICS_OCR_MAX_OBJECTS = Math.max(0, Number(process.env.OFFICE_GRAPHICS_OCR_MAX_OBJECTS || 48));

async function retryWithBackoff<T>(
    fn: () => Promise<T>,
    retries = 3,
    delayMs = 2000,
    factor = 2
): Promise<T> {
    let lastError: any;
    for (let i = 0; i < retries; i++) {
        try {
            return await fn();
        } catch (err: any) {
            lastError = err;
            if (err instanceof DocumentProcessingCancelledError || err?.message?.includes("cancelled")) {
                throw err;
            }
            if (err?.retryable === false) throw err;
            if (i < retries - 1) {
                const backoff = delayMs * Math.pow(factor, i) + Math.random() * 1000;
                console.warn(`[DocumentService] OCR Retryable error: ${err?.message || err}. Retrying in ${Math.round(backoff)}ms (Attempt ${i + 1}/${retries})`);
                await new Promise(resolve => setTimeout(resolve, backoff));
            }
        }
    }
    throw lastError;
}
const TOFU_CHAR_PATTERN = /[■□▢▣▤▥▦▧▨▩▪▫◼◻◾◽█▓▒]+/g;

function hasMeaningfulExtractedText(text: string): boolean {
    const normalized = String(text || "")
        .replace(/<§§FM_PAGE:\d+§§>/g, "")
        .split(EXACT_PAGE_FAILED_PLACEHOLDER).join("")
        .trim();
    return normalized.length > 0;
}

export function shouldUseScannedPdfBatch(
    nativeTextPageCount: number,
    totalPageCount: number,
    threshold = EXACT_SCAN_BATCH_THRESHOLD,
): boolean {
    if (totalPageCount < 1) return false;
    const boundedNativeCount = Math.max(0, Math.min(totalPageCount, nativeTextPageCount));
    return (totalPageCount - boundedNativeCount) / totalPageCount >= threshold;
}

type PdfLayoutBatchExtractor = typeof extractLayoutWithDocumentOcrBatch;

export interface CompletePdfLayoutPageExtraction {
    pages: Array<TranslationLayoutPage | undefined>;
    failures: OfficeGraphicOcrFailure[];
    completedInputIds: string[];
    requestCount: number;
    inputDurationMs: Record<string, number>;
}

export async function extractCompletePdfLayoutPages(
    pagePdfs: string[],
    prompt: string,
    options?: {
        seedPages?: Array<TranslationLayoutPage | undefined>;
        batchSize?: number;
        concurrency?: number;
        retries?: number;
        recoveryRetries?: number;
        cancellationCheck?: () => Promise<boolean>;
        extractBatch?: PdfLayoutBatchExtractor;
        onProgress?: (completed: number, total: number) => Promise<void> | void;
    },
): Promise<CompletePdfLayoutPageExtraction> {
    const pages: Array<TranslationLayoutPage | undefined> = Array.from(
        { length: pagePdfs.length },
        (_, index) => {
            const seedPage = options?.seedPages?.[index];
            return seedPage ? { ...seedPage, pageNumber: index + 1 } : undefined;
        },
    );
    const pendingPageIndexes = pages
        .map((page, index) => (!page || page.blocks.length === 0 ? index : -1))
        .filter(index => index >= 0);
    if (pendingPageIndexes.length === 0) {
        return {
            pages,
            failures: [],
            completedInputIds: pagePdfs.map((_, index) => `page-${index + 1}`),
            requestCount: 0,
            inputDurationMs: {},
        };
    }

    const extractBatch = options?.extractBatch || extractLayoutWithDocumentOcrBatch;
    const batchSize = Math.max(1, Math.min(3, options?.batchSize || EXACT_LAYOUT_OCR_BATCH_SIZE));
    const batches: number[][] = [];
    for (let index = 0; index < pendingPageIndexes.length; index += batchSize) {
        batches.push(pendingPageIndexes.slice(index, index + batchSize));
    }

    const recoveryPageIndexes = new Set<number>();
    const inputDurationMs: Record<string, number> = {};
    let requestCount = 0;
    let nextBatchIndex = 0;
    let attemptedPageCount = 0;
    const workerCount = Math.max(
        1,
        Math.min(
            batches.length,
            options?.concurrency || EXACT_LAYOUT_OCR_CONCURRENCY,
        ),
    );
    const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
            const batchIndex = nextBatchIndex;
            nextBatchIndex += 1;
            if (batchIndex >= batches.length) return;
            const pageIndexes = batches[batchIndex]!;
            const batchStartedAt = Date.now();
            try {
                const inputs = pageIndexes.map(pageIndex => ({
                    id: `page-${pageIndex + 1}`,
                    localPath: pagePdfs[pageIndex]!,
                    filename: path.basename(pagePdfs[pageIndex]!),
                }));
                const extracted = await retryWithBackoff(async () => {
                    requestCount += 1;
                    const result = await extractBatch(inputs, prompt, {
                        cancellationCheck: options?.cancellationCheck,
                    });
                    if (!result) throw new Error("Structured layout OCR provider is unavailable");
                    return result;
                }, options?.retries || EXACT_LAYOUT_OCR_RETRIES, 1500);
                for (const pageIndex of pageIndexes) {
                    const inputId = `page-${pageIndex + 1}`;
                    const page = extracted[inputId];
                    if (!page || page.blocks.length === 0) {
                        recoveryPageIndexes.add(pageIndex);
                        continue;
                    }
                    pages[pageIndex] = { ...page, pageNumber: pageIndex + 1 };
                }
            } catch (error: any) {
                if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) {
                    throw error;
                }
                for (const pageIndex of pageIndexes) recoveryPageIndexes.add(pageIndex);
            } finally {
                const batchDurationMs = Date.now() - batchStartedAt;
                for (const pageIndex of pageIndexes) {
                    const inputId = `page-${pageIndex + 1}`;
                    inputDurationMs[inputId] = (inputDurationMs[inputId] || 0) + batchDurationMs;
                }
                attemptedPageCount += pageIndexes.length;
                await options?.onProgress?.(attemptedPageCount, pendingPageIndexes.length);
            }
        }
    });
    await Promise.all(workers);

    for (const pageIndex of pendingPageIndexes) {
        if (!pages[pageIndex] || pages[pageIndex]!.blocks.length === 0) {
            recoveryPageIndexes.add(pageIndex);
        }
    }

    const failures: OfficeGraphicOcrFailure[] = [];
    const recoveryIndexes = [...recoveryPageIndexes].sort((left, right) => left - right);
    let nextRecoveryIndex = 0;
    const recoveryWorkers = Array.from(
        { length: Math.max(1, Math.min(2, recoveryIndexes.length)) },
        async () => {
            while (true) {
                const queueIndex = nextRecoveryIndex;
                nextRecoveryIndex += 1;
                if (queueIndex >= recoveryIndexes.length) return;
                const pageIndex = recoveryIndexes[queueIndex]!;
                const inputId = `page-${pageIndex + 1}`;
                const recoveryStartedAt = Date.now();
                try {
                    const input = {
                        id: inputId,
                        localPath: pagePdfs[pageIndex]!,
                        filename: path.basename(pagePdfs[pageIndex]!),
                    };
                    const extracted = await retryWithBackoff(async () => {
                        requestCount += 1;
                        const result = await extractBatch([input], prompt, {
                            cancellationCheck: options?.cancellationCheck,
                        });
                        if (!result) throw new Error("Structured layout OCR provider is unavailable");
                        return result;
                    }, options?.recoveryRetries || EXACT_LAYOUT_OCR_RECOVERY_RETRIES, 1500);
                    const page = extracted[inputId];
                    if (!page || page.blocks.length === 0) {
                        throw new Error("Single-page layout recovery returned no blocks");
                    }
                    pages[pageIndex] = { ...page, pageNumber: pageIndex + 1 };
                } catch (error: any) {
                    if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) {
                        throw error;
                    }
                    failures.push({
                        objectId: inputId,
                        reason: `layout OCR: ${String(error?.message || error).slice(0, 980)}`,
                    });
                } finally {
                    inputDurationMs[inputId] = (inputDurationMs[inputId] || 0) + (Date.now() - recoveryStartedAt);
                }
            }
        },
    );
    await Promise.all(recoveryWorkers);

    return {
        pages,
        failures,
        completedInputIds: pages
            .map((page, index) => (page && page.blocks.length > 0 ? `page-${index + 1}` : ""))
            .filter(Boolean),
        requestCount,
        inputDurationMs,
    };
}

const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "openai-embedding";
const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 1536) || 1536;
const CASES_COLLECTION = "cases_collection";
const EXACT_TEXT_STRUCTURE_VERSION = "pdf-layout-blocks-v26";
export const OFFICE_TRANSLATION_STYLE_MAP = [
    "p[style-name='Spec Title'] => h1:fresh",
    "p[style-name='Spec Heading'] => h2:fresh",
    "p[style-name='Claims Heading'] => h2:fresh",
    "p[style-name='Abstract Title'] => h2:fresh",
];

function errorHttpStatus(error: any): number | undefined {
    const status = Number(error?.status ?? error?.statusCode);
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

function layoutPageToText(page: TranslationLayoutPage): string {
    return page.blocks
        .filter(block => block.text.trim() && block.kind !== "figure" && block.kind !== "barcode")
        .slice()
        .sort((left, right) => left.readingOrder - right.readingOrder)
        .map(block => {
            if (block.kind === "title") return `# ${block.text.trim()}`;
            if (block.kind === "heading") return `## ${block.text.trim()}`;
            return block.text.trim();
        })
        .join("\n\n");
}

function errorTransportCode(error: any): string | undefined {
    const value = error?.transportCode ?? error?.cause?.code ?? error?.code;
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRetryableHttpStatus(status: number | undefined): boolean {
    if (status == null) return true;
    return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export class DocumentOcrProviderChainError extends Error {
    readonly code = "DOCUMENT_OCR_PROVIDER_CHAIN_FAILED";

    constructor(
        readonly primaryStatus: number | undefined,
        readonly fallbackStatus: number | undefined,
        readonly retryable: boolean,
        message: string,
    ) {
        super(message);
        this.name = "DocumentOcrProviderChainError";
    }
}

export interface OfficeGraphicOcrFailure {
    objectId: string;
    reason: string;
}

export class OfficeGraphicOcrIncompleteError extends Error {
    readonly code = "OFFICE_GRAPHIC_OCR_INCOMPLETE";
    readonly retryable: boolean;
    readonly primaryStatus: number | undefined;
    readonly fallbackStatus: number | undefined;

    constructor(
        readonly failures: OfficeGraphicOcrFailure[],
        readonly graphicObjectCount: number,
        readonly eligibleGraphicCount: number,
        readonly extractionAudit: TranslationSourceExtractionAudit,
    ) {
        const objectIds = failures.map(failure => failure.objectId).join(",");
        const reasons = failures
            .slice(0, 3)
            .map(failure => `${failure.objectId}: ${failure.reason}`)
            .join(" | ");
        super(
            `Office graphic OCR incomplete: failed=${failures.length} eligible=${eligibleGraphicCount} `
            + `objects=${graphicObjectCount} failedObjectIds=${objectIds}${reasons ? ` reasons=${reasons}` : ""}`
        );
        this.name = "OfficeGraphicOcrIncompleteError";
        this.retryable = extractionAudit.retryable !== false;
        this.primaryStatus = extractionAudit.primaryStatus;
        this.fallbackStatus = extractionAudit.fallbackStatus;
    }
}

export class PagedOcrIncompleteError extends Error {
    readonly code = "PAGED_OCR_INCOMPLETE";
    readonly retryable: boolean;
    readonly primaryStatus: number | undefined;
    readonly fallbackStatus: number | undefined;

    constructor(readonly extractionAudit: TranslationSourceExtractionAudit) {
        super(
            `Paged OCR incomplete: failed=${extractionAudit.failedInputIds.length} `
            + `pages=${extractionAudit.inputObjectCount} failedInputIds=${extractionAudit.failedInputIds.join(",")}`
        );
        this.name = "PagedOcrIncompleteError";
        this.retryable = extractionAudit.retryable !== false;
        this.primaryStatus = extractionAudit.primaryStatus;
        this.fallbackStatus = extractionAudit.fallbackStatus;
    }
}

type MammothHtmlNode = Record<string, any>;

function renderMammothInline(nodes: MammothHtmlNode[], embeddedText: Map<string, string>): string {
    return nodes.map(node => {
        if (typeof node?.["#text"] === "string") return node["#text"];
        const name = Object.keys(node || {}).find(key => key !== ":@");
        if (!name) return "";
        const children = Array.isArray(node[name]) ? node[name] : [];
        const inner = renderMammothInline(children, embeddedText);
        if (name === "strong" || name === "b") return `**${inner}**`;
        if (name === "em" || name === "i") return `*${inner}*`;
        if (name === "u") return `<u>${inner}</u>`;
        if (name === "sub") return `<sub>${inner}</sub>`;
        if (name === "sup") return `<sup>${inner}</sup>`;
        if (name === "br") return "\n";
        if (name === "a") {
            const href = String(node?.[":@"]?.href || "").trim();
            return href ? `[${inner}](${href})` : inner;
        }
        if (name === "img") {
            const src = String(node?.[":@"]?.src || "");
            const text = embeddedText.get(src)?.trim() || "";
            return text ? `\n\n${text}\n\n` : "";
        }
        return inner;
    }).join("");
}

function collectMammothTableRows(nodes: MammothHtmlNode[]): MammothHtmlNode[] {
    const rows: MammothHtmlNode[] = [];
    for (const node of nodes) {
        const name = Object.keys(node || {}).find(key => key !== ":@");
        if (!name) continue;
        if (name === "tr") rows.push(node);
        const children = Array.isArray(node[name]) ? node[name] : [];
        rows.push(...collectMammothTableRows(children));
    }
    return rows;
}

function renderMammothTable(nodes: MammothHtmlNode[], embeddedText: Map<string, string>): string {
    const rows = collectMammothTableRows(nodes).map(row => {
        const cells = (row.tr || [])
            .filter((node: MammothHtmlNode) => Object.prototype.hasOwnProperty.call(node, "td") || Object.prototype.hasOwnProperty.call(node, "th"))
            .map((node: MammothHtmlNode) => {
                const children = node.td || node.th || [];
                return renderMammothInline(children, embeddedText).replace(/\s+/g, " ").trim();
            });
        return cells;
    }).filter(cells => cells.length > 0);
    if (rows.length === 0) return "";
    const width = Math.max(...rows.map(row => row.length));
    const normalized = rows.map(row => [...row, ...Array(Math.max(0, width - row.length)).fill("")]);
    return [
        `| ${normalized[0]!.join(" | ")} |`,
        `| ${Array(width).fill("---").join(" | ")} |`,
        ...normalized.slice(1).map(row => `| ${row.join(" | ")} |`),
    ].join("\n");
}

function renderMammothBlocks(nodes: MammothHtmlNode[], embeddedText: Map<string, string>): string {
    const blocks: string[] = [];
    for (const node of nodes) {
        if (typeof node?.["#text"] === "string") {
            if (node["#text"].trim()) blocks.push(node["#text"]);
            continue;
        }
        const name = Object.keys(node || {}).find(key => key !== ":@");
        if (!name) continue;
        const children = Array.isArray(node[name]) ? node[name] : [];
        if (/^h[1-6]$/.test(name)) {
            blocks.push(`${"#".repeat(Number(name.slice(1)))} ${renderMammothInline(children, embeddedText).trim()}`);
        } else if (name === "p") {
            blocks.push(renderMammothInline(children, embeddedText).trim());
        } else if (name === "ul" || name === "ol") {
            for (const child of children) {
                if (!Array.isArray(child.li)) continue;
                const item = renderMammothInline(child.li, embeddedText).trim();
                if (item) blocks.push(name === "ul" ? `- ${item}` : item);
            }
        } else if (name === "table") {
            blocks.push(renderMammothTable(children, embeddedText));
        } else {
            const nested = renderMammothBlocks(children, embeddedText).trim();
            if (nested) blocks.push(nested);
        }
    }
    return blocks.filter(Boolean).join("\n\n");
}

export function mammothHtmlToTranslationText(html: string, embeddedText: Map<string, string> = new Map()): string {
    const parser = new XMLParser({
        preserveOrder: true,
        ignoreAttributes: false,
        attributeNamePrefix: "",
        trimValues: false,
        parseTagValue: false,
    });
    const parsed = parser.parse(`<flowmind-root>${html}</flowmind-root>`) as MammothHtmlNode[];
    const root = parsed.find(node => Array.isArray(node?.["flowmind-root"]));
    return renderMammothBlocks(root?.["flowmind-root"] || [], embeddedText)
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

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

function stableQdrantPointId(docId: string, chunkIndex: number): string {
    const hex = crypto
        .createHash("sha256")
        .update(`${docId}:${chunkIndex}`)
        .digest("hex");
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20, 32),
    ].join("-");
}

async function deleteQdrantVectorsForDocument(qdrantUrl: string, collectionName: string, docId: string): Promise<void> {
    try {
        const deleteRes = await fetch(`${qdrantUrl}/collections/${collectionName}/points/delete?wait=true`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                filter: {
                    must: [
                        {
                            key: "docId",
                            match: { value: docId }
                        }
                    ]
                }
            })
        });
        if (!deleteRes.ok) {
            console.warn(`[DocumentService] Qdrant deletion response not OK: ${await deleteRes.text()}`);
        }
    } catch (err) {
        console.error(`[DocumentService] Failed to delete Qdrant points for Document ${docId}:`, err);
    }
}

const execFileAsync = promisify(execFile);

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}


@Injectable()
export class DocumentsService {
    private readonly uploadDir = path.join(process.cwd(), "uploads");
    private readonly previewWarmups = new Set<string>();
    private readonly catalogQueueing = new Set<string>();
    private readonly catalogExtractions = new Map<string, Promise<void>>();
    private contentIdentityBackfill?: Promise<void>;
    private documentOcrPrompt?: Promise<string>;
    private documentLayoutOcrPrompt?: Promise<string>;
    private readonly exactCacheMigrations = new Map<string, Promise<void>>();
    private readonly pageImageRenders = new Map<string, Promise<string>>();
    private readonly layoutBlockImageRenders = new Map<string, Promise<string>>();

    constructor(
        private readonly store: StoreService,
        private readonly agentClientService: AgentClientService,
        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor
    ) { }

    async onModuleInit() {
        await fs.mkdir(this.uploadDir, { recursive: true });
    }

    private async ensureContentIdentityBackfill(): Promise<void> {
        if (!this.contentIdentityBackfill) {
            this.contentIdentityBackfill = this.backfillLegacyContentIdentities();
        }
        try {
            await this.contentIdentityBackfill;
        } catch (error) {
            this.contentIdentityBackfill = undefined;
            throw error;
        }
    }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }

    private contentIdentity(buffer: Buffer, lawyerId: string) {
        const contentHash = crypto.createHash("sha256").update(buffer).digest("hex");
        const registryId = crypto.createHash("sha256").update(lawyerId).update("\0").update(contentHash).digest("hex");
        return { contentHash, registryId };
    }

    private async backfillLegacyContentIdentities(): Promise<void> {
        const legacyDocuments = await this.store.documents.find({
            $or: [{ contentHash: { $exists: false } }, { registryId: { $exists: false } }],
        }).project({ id: 1, lawyerId: 1, storagePath: 1, filename: 1, caseId: 1, ragStatus: 1 }).limit(1_000).toArray();
        if (legacyDocuments.length === 0) return;

        let repaired = 0;
        const concurrency = 4;
        for (let offset = 0; offset < legacyDocuments.length; offset += concurrency) {
            await Promise.allSettled(legacyDocuments.slice(offset, offset + concurrency).map(async (document) => {
                const buffer = await fs.readFile(document.storagePath);
                const { contentHash, registryId } = this.contentIdentity(buffer, document.lawyerId);
                try {
                    await this.store.fileRegistry.updateOne(
                        { raw_hash: registryId },
                        {
                            $setOnInsert: {
                                raw_hash: registryId,
                                doc_id: document.id,
                                rag_status: document.ragStatus || "not_indexed",
                                rag_namespace: document.caseId,
                                storage_path: document.storagePath,
                                original_filename: document.filename,
                            },
                            $set: { content_hash: contentHash, lawyer_id: document.lawyerId },
                        },
                        { upsert: true },
                    );
                } catch (error: any) {
                    if (error?.code !== 11000) throw error;
                }
                await this.store.documents.updateOne(
                    { id: document.id },
                    { $set: { contentHash, registryId } },
                );
                repaired += 1;
            }));
        }
        console.log(`[DocumentService] Backfilled content identity for ${repaired}/${legacyDocuments.length} documents`);
    }

    async uploadDocumentBase64(
        caseId: string,
        lawyerId: string,
        filename: string,
        base64Content: string,
        intent: UploadIntent = "agent_read",
        options?: { autoArchive?: boolean },
    ): Promise<StoredDocument & { deduplicated?: boolean }> {

        // Ensure case exists for persistent cases
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_") && !caseId.startsWith("kb_")) {
            const c = await this.store.cases.findOne({ id: caseId, lawyerId });
            if (!c) throw new NotFoundException("Case not found");
        }

        const buffer = Buffer.from(base64Content, "base64");
        const { contentHash, registryId } = this.contentIdentity(buffer, lawyerId);
        const existingLogical = await this.store.documents.findOne({
            lawyerId,
            contentHash,
            $or: [{ caseId }, { workspaceCaseId: caseId }],
        });
        const existingRegistry = await this.store.fileRegistry.findOne({ raw_hash: registryId });
        const canonicalDocument = existingRegistry
            ? await this.store.documents.findOne({ id: existingRegistry.doc_id, lawyerId })
            : await this.store.documents.findOne({ lawyerId, contentHash });
        const id = existingLogical?.id || this.createId("doc");
        const isDuplicate = Boolean(existingLogical || existingRegistry || canonicalDocument);
        if (isDuplicate) {
            console.log(`[DocumentService] Content deduplication match for ${filename} (${contentHash.slice(0, 12)})`);
        }

        const effectiveFilename = existingLogical?.filename || filename;
        const ext = path.extname(effectiveFilename);
        const diskFilename = `${id}${ext}`;
        const storagePath = existingLogical?.storagePath || existingRegistry?.storage_path || canonicalDocument?.storagePath || path.join(this.uploadDir, diskFilename);

        try {
            await fs.access(storagePath);
        } catch {
            await fs.writeFile(storagePath, buffer);
        }

        const docType = this.inferTypeFromFilename(effectiveFilename);
        const hasCachedDefaultText = (await this.readCachedText(this.getTextCachePath(storagePath, "default"))).length > 0;
        const hasCachedExactText = (await this.readCachedText(this.getTextCachePath(storagePath, "exact"))).length > 0;
        const initialStatusByMode: ParseStatusByMode = {
            default: hasCachedDefaultText ? "completed" : "pending",
            exact: hasCachedExactText ? "completed" : "pending",
        };
        const initialErrorByMode: ParseErrorByMode = {};
        const initialStatus: StoredDocument["parseStatus"] = initialStatusByMode.default;
        const initialParseError = initialErrorByMode.default;
        const inheritedExactParseVersion = hasCachedExactText
            && canonicalDocument?.contentHash === contentHash
            ? canonicalDocument.parseVersionByMode?.exact
            : undefined;
        const inheritedExactExtractionAudit = inheritedExactParseVersion === EXACT_TEXT_STRUCTURE_VERSION
            && canonicalDocument?.extractionAuditByMode?.exact
            ? {
                ...canonicalDocument.extractionAuditByMode.exact,
                docId: id,
                filename: effectiveFilename,
            }
            : undefined;

        const inheritedCatalog = canonicalDocument?.contentHash === contentHash && canonicalDocument.catalogStatus === "completed"
            ? canonicalDocument.extractedMeta
            : undefined;
        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename: effectiveFilename,
            type: docType,
            parseStatusByMode: initialStatusByMode,
            parseErrorByMode: initialErrorByMode,
            parseStatus: initialStatus,
            parseError: initialParseError,
            ...(inheritedExactParseVersion ? { parseVersionByMode: { exact: inheritedExactParseVersion } } : {}),
            ...(inheritedExactExtractionAudit ? { extractionAuditByMode: { exact: inheritedExactExtractionAudit } } : {}),
            ragStatus: "not_indexed",
            contentHash,
            registryId,
            catalogStatus: inheritedCatalog ? "completed" : "pending",
            ...(inheritedCatalog ? { extractedMeta: inheritedCatalog } : {}),
            processingStage: inheritedCatalog ? "completed" : "catalog_queued",
            processingProgress: inheritedCatalog
                ? { label: "轻量目录已完成", percent: 100 }
                : { label: "等待轻量目录提取", percent: 5 },
            ...(options?.autoArchive
                ? { autoArchiveStatus: "pending" as const, autoArchiveRequestedAt: new Date().toISOString() }
                : {}),
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };

        if (!existingLogical) {
             await this.store.documents.insertOne(doc);
        } else if (options?.autoArchive) {
            await this.store.documents.updateOne(
                { id: existingLogical.id },
                {
                    $set: {
                        autoArchiveStatus: "pending",
                        autoArchiveRequestedAt: new Date().toISOString(),
                        processingStage: existingLogical.catalogStatus === "completed" ? "catalog_extracting" : "catalog_queued",
                        processingProgress: {
                            label: existingLogical.catalogStatus === "completed" ? "等待 AI 自动归档" : "等待轻量目录提取",
                            percent: existingLogical.catalogStatus === "completed" ? 90 : 5,
                        },
                    },
                    $unset: { autoArchiveReason: "" },
                },
            );
        }

        try {
            await this.store.fileRegistry.updateOne(
                { raw_hash: registryId },
                {
                    $setOnInsert: {
                        raw_hash: registryId,
                        doc_id: canonicalDocument?.id || id,
                        rag_status: canonicalDocument?.ragStatus || "not_indexed",
                        rag_namespace: canonicalDocument?.caseId || caseId,
                        storage_path: storagePath,
                        original_filename: effectiveFilename,
                    },
                    $set: { content_hash: contentHash, lawyer_id: lawyerId },
                },
                { upsert: true },
            );
        } catch (error: any) {
            if (error?.code !== 11000) throw error;
        }

        if (!existingLogical && inheritedCatalog) {
            await this.applyExtractedMetaToCase(caseId, inheritedCatalog);
            if (options?.autoArchive) {
                void this.autoArchiveDocument(id, lawyerId, inheritedCatalog).catch(() => {});
            }
        } else if (existingLogical?.catalogStatus === "completed" && existingLogical.extractedMeta && options?.autoArchive) {
            void this.autoArchiveDocument(existingLogical.id, lawyerId, existingLogical.extractedMeta).catch(() => {});
        }

        const latestDoc = await this.store.documents.findOne({ id, lawyerId });
        const latestStatus = latestDoc ? this.getModeStatus(latestDoc, "default") : "pending";
        const ragStatus = latestDoc?.ragStatus ?? "not_indexed";
        const shouldQueue = shouldQueueEmbeddingForUpload({
            intent,
            hasCachedDefaultText,
            latestStatus,
            ragStatus
        });

        if (shouldQueue) {
            await this.setRagStatus(id, "pending");
            await this.setModeStatus(id, "default", "pending");
            await this.clearModeError(id, "default");

            if (typeof this.documentProcessor?.removeQueuedJob === "function") {
                await this.documentProcessor.removeQueuedJob(id, "default").catch((err: any) => {
                    console.warn(`[DocumentService] Failed removing stale queued job for ${id} before vectorize: ${err?.message || err}`);
                });
            }

            this.documentProcessor.addEmbeddingJob({
                docId: id, caseId, storagePath, filename: effectiveFilename, docType, parseMode: "default", indexForRag: true
            }).catch((err: any) => {
                console.error(`Failed to process document ${id}`, err);
                this.setRagStatus(id, "not_indexed").catch(() => { });
                this.setModeFailed(id, "default", err?.message || "Failed to enqueue document processing job").catch(() => { });
            });
        }

        await this.queueDocumentCatalog(id).catch((err: any) => {
            console.error(`[DocumentService] Failed to queue catalog extraction for ${id}:`, err?.message || err);
        });
        const finalDoc = await this.store.documents.findOne({ id, lawyerId });
        if (finalDoc) return { ...finalDoc, deduplicated: isDuplicate };
        return { ...doc, deduplicated: isDuplicate };
    }

    async recoverPendingCatalogJobs(): Promise<number> {
        const staleBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString();
        const candidates = await this.store.documents.find({
            $or: [
                { catalogStatus: { $exists: false } },
                { catalogStatus: "pending" },
                { catalogStatus: "processing", catalogUpdatedAt: { $lt: staleBefore } },
                { catalogStatus: "processing", catalogUpdatedAt: { $exists: false } },
            ],
        }).sort({ uploadedAt: 1 }).limit(500).toArray();

        await Promise.allSettled(candidates.map(async (document) => {
            if (document.catalogStatus === "processing") {
                await this.store.documents.updateOne(
                    { id: document.id, catalogStatus: "processing" },
                    { $set: { catalogStatus: "pending", catalogUpdatedAt: new Date().toISOString() }, $unset: { catalogError: "" } }
                );
            }
            await this.queueDocumentCatalog(document.id);
        }));
        if (candidates.length > 0) console.log(`[DocumentService] Recovered ${candidates.length} pending catalog jobs`);
        return candidates.length;
    }

    private inferTypeFromFilename(filename: string): string {
        void filename;
        return "document";
    }

    private async readCachedText(txtPath: string): Promise<string> {
        try {
            const cached = await fs.readFile(txtPath, "utf-8");
            return cached?.trim() ? cached : "";
        } catch {
            return "";
        }
    }

    private getTextCachePath(storagePath: string, parseMode: ParseMode): string {
        return parseMode === "exact" ? `${storagePath}.exact.txt` : `${storagePath}.txt`;
    }

    private getLayoutCachePath(storagePath: string): string {
        return `${storagePath}.exact.layout.json`;
    }

    private async readLayoutCache(storagePath: string): Promise<TranslationLayoutDocument | undefined> {
        try {
            const parsed = JSON.parse(await fs.readFile(this.getLayoutCachePath(storagePath), "utf-8"));
            if (parsed?.version !== 1 || !Array.isArray(parsed?.pages) || parsed.pages.length === 0) return undefined;
            return parsed as TranslationLayoutDocument;
        } catch {
            return undefined;
        }
    }

    private async writeLayoutCache(storagePath: string, layout: TranslationLayoutDocument): Promise<void> {
        await fs.writeFile(this.getLayoutCachePath(storagePath), JSON.stringify(layout), "utf-8");
    }

    private async readArchivedText(docId: string, parseMode: ParseMode | "catalog"): Promise<string> {
        if (!this.store.documentTextChunks) return "";
        const chunks = await this.store.documentTextChunks
            .find({ docId, parseMode })
            .sort({ chunkIndex: 1 })
            .toArray();
        return chunks.map(chunk => chunk.text).join("");
    }

    private async persistArchivedText(docId: string, parseMode: ParseMode | "catalog", text: string): Promise<void> {
        if (!this.store.documentTextChunks || !text.trim()) return;
        const updatedAt = new Date().toISOString();
        const chunks = [];
        for (let offset = 0, chunkIndex = 0; offset < text.length; offset += DOCUMENT_TEXT_CHUNK_CHARS, chunkIndex += 1) {
            chunks.push({
                id: `${docId}:${parseMode}:${chunkIndex}`,
                docId,
                parseMode,
                chunkIndex,
                text: text.slice(offset, offset + DOCUMENT_TEXT_CHUNK_CHARS),
                updatedAt,
            });
        }
        await this.store.documentTextChunks.deleteMany({ docId, parseMode });
        if (chunks.length > 0) await this.store.documentTextChunks.insertMany(chunks);
    }

    private getModeStatus(doc: StoredDocument, parseMode: ParseMode): ParseStatus {
        if (parseMode === "default") {
            return doc.parseStatusByMode?.default ?? doc.parseStatus ?? "pending";
        }
        return doc.parseStatusByMode?.exact ?? "pending";
    }

    private getModeError(doc: StoredDocument, parseMode: ParseMode): string | undefined {
        if (parseMode === "default") {
            return doc.parseErrorByMode?.default ?? doc.parseError;
        }
        return doc.parseErrorByMode?.exact;
    }

    private async readBestAvailableText(
        doc: StoredDocument,
        parseMode: ParseMode
    ): Promise<{ text: string; sourceParseMode: ParseMode }> {
        const ext = path.extname(doc.filename).toLowerCase();

        if ((ext === ".txt" || ext === ".md" || ext === ".csv") && parseMode === "default") {
            try {
                const rawText = await fs.readFile(doc.storagePath, "utf-8");
                if (rawText.trim()) return { text: rawText, sourceParseMode: "default" };
            } catch {
                // Fall through to cached text.
            }
        }

        const requested = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
        if (requested && hasMeaningfulExtractedText(requested)) return { text: requested, sourceParseMode: parseMode };

        const archived = await this.readArchivedText(doc.id, parseMode);
        if (archived && hasMeaningfulExtractedText(archived)) return { text: archived, sourceParseMode: parseMode };

        if (parseMode === "default") {
            const exact = await this.readCachedText(this.getTextCachePath(doc.storagePath, "exact"));
            if (exact && hasMeaningfulExtractedText(exact)) return { text: exact, sourceParseMode: "exact" };

            const archivedExact = await this.readArchivedText(doc.id, "exact");
            if (archivedExact && hasMeaningfulExtractedText(archivedExact)) return { text: archivedExact, sourceParseMode: "exact" };
        }

        return { text: "", sourceParseMode: parseMode };
    }

    private canWarmupPreviewText(filename: string): boolean {
        const strategy = ParserRouter.resolve(path.extname(filename), "default");
        return strategy === "read_text" || strategy === "docx_mammoth" || strategy === "xml_native";
    }

    private schedulePreviewTextWarmup(doc: StoredDocument): void {
        if (!this.canWarmupPreviewText(doc.filename)) return;

        const key = `${doc.id}:default`;
        if (this.previewWarmups.has(key)) return;
        this.previewWarmups.add(key);

        void this.warmupPreviewText(doc).catch((err: any) => {
            console.warn(`[DocumentService] Preview warmup failed for ${doc.filename}: ${err?.message || err}`);
        }).finally(() => {
            this.previewWarmups.delete(key);
        });
    }

    private async warmupPreviewText(doc: StoredDocument): Promise<void> {
        if (await this.readCachedText(this.getTextCachePath(doc.storagePath, "default"))) return;

        await this.setModeStatus(doc.id, "default", "processing");
        await this.clearModeError(doc.id, "default");

        try {
            const strategy = ParserRouter.resolve(path.extname(doc.filename), "default");
            const text = await this.extractTextByStrategy(strategy, {
                docId: doc.id,
                filePath: doc.storagePath,
                filename: doc.filename,
                parseMode: "default"
            });

            if (!text || !text.trim()) {
                throw new Error("Extracted preview text is empty");
            }

            await fs.writeFile(this.getTextCachePath(doc.storagePath, "default"), text, "utf-8");
            await this.setModeStatus(doc.id, "default", "completed");
            await this.clearModeError(doc.id, "default");
            console.log(`[DocumentService] Preview text warmed for ${doc.filename} (${text.length} chars)`);

            const latest = await this.store.documents.findOne({ id: doc.id });
            if (latest?.deepRequestedAt) {
                await this.queueDocumentProcessing(doc.id, "default", { indexForRag: true });
            }
        } catch (err: any) {
            await this.setModeFailed(doc.id, "default", err?.message || "Preview text extraction failed");
            throw err;
        }
    }

    private async setModeStatus(docId: string, parseMode: ParseMode, status: ParseStatus): Promise<void> {
        const setPayload: Record<string, unknown> = {
            [`parseStatusByMode.${parseMode}`]: status,
        };
        if (parseMode === "default") {
            setPayload.parseStatus = status;
        }
        await this.store.documents.updateOne({ id: docId }, { $set: setPayload });
    }

    private async setExactExtractionAudit(docId: string, audit: TranslationSourceExtractionAudit): Promise<void> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) return;
        const linkedDocuments = typeof (this.store.documents as any).find === "function"
            ? await this.store.documents.find({ storagePath: doc.storagePath }).project({ id: 1, filename: 1 }).toArray()
            : [doc];
        await Promise.all(linkedDocuments.map(linkedDocument => this.store.documents.updateOne(
            { id: linkedDocument.id },
            {
                $set: {
                    "extractionAuditByMode.exact": {
                        ...audit,
                        docId: linkedDocument.id,
                        filename: linkedDocument.filename || audit.filename,
                    },
                },
            },
        )));
    }

    private async setRagStatus(docId: string, status: StoredFileRegistry["rag_status"]): Promise<void> {
        await Promise.all([
            this.store.fileRegistry.updateMany(
                { doc_id: docId },
                { $set: { rag_status: status } }
            ),
            this.store.documents.updateOne(
                { id: docId },
                { $set: { ragStatus: status } }
            )
        ]);
    }

    private async clearModeError(docId: string, parseMode: ParseMode): Promise<void> {
        const unsetPayload: Record<string, "" | 1 | true> = {
            [`parseErrorByMode.${parseMode}`]: "",
        };
        if (parseMode === "default") {
            unsetPayload.parseError = "";
        }
        await this.store.documents.updateOne({ id: docId }, { $unset: unsetPayload });
    }

    private async setModeError(docId: string, parseMode: ParseMode, reason: string): Promise<void> {
        const setPayload: Record<string, unknown> = {
            [`parseErrorByMode.${parseMode}`]: reason,
        };
        if (parseMode === "default") {
            setPayload.parseError = reason;
        }
        await this.store.documents.updateOne({ id: docId }, { $set: setPayload });
    }

    private async setModeFailed(docId: string, parseMode: ParseMode, reason: string): Promise<void> {
        await this.setModeStatus(docId, parseMode, "failed");
        await this.setModeError(docId, parseMode, reason);
        await this.setProcessingProgress(docId, "failed", parseMode === "exact" ? "精确解析失败" : "全文解析失败", 100);
    }

    private async ensureExactCacheVersion(doc: StoredDocument): Promise<void> {
        if (doc.parseVersionByMode?.exact === EXACT_TEXT_STRUCTURE_VERSION) return;
        const migrationKey = doc.storagePath;
        const existing = this.exactCacheMigrations.get(migrationKey);
        if (existing) return existing;

        const migration = (async () => {
            const latest = await this.store.documents.findOne({ id: doc.id });
            if (!latest || latest.parseVersionByMode?.exact === EXACT_TEXT_STRUCTURE_VERSION) return;
            const cachePath = this.getTextCachePath(latest.storagePath, "exact");
            await fs.rm(cachePath, { force: true });
            await fs.rm(this.getLayoutCachePath(latest.storagePath), { force: true });
            const sharedFilter = latest.contentHash
                ? { lawyerId: latest.lawyerId, contentHash: latest.contentHash, storagePath: latest.storagePath }
                : { id: latest.id };
            let sharedDocIds = [latest.id];
            if (typeof (this.store.documents as any).find === "function") {
                const sharedDocuments = await this.store.documents.find(sharedFilter).project({ id: 1 }).toArray();
                sharedDocIds = sharedDocuments.map(candidate => candidate.id).filter(Boolean);
            }
            await this.store.documentTextChunks?.deleteMany({ docId: { $in: sharedDocIds }, parseMode: "exact" });
            const update = {
                $set: {
                    "parseVersionByMode.exact": EXACT_TEXT_STRUCTURE_VERSION,
                    "parseStatusByMode.exact": "pending" as const,
                },
                $unset: {
                    "parseErrorByMode.exact": "" as const,
                    "extractionAuditByMode.exact": "" as const,
                },
            };
            if (typeof (this.store.documents as any).updateMany === "function") {
                await this.store.documents.updateMany(sharedFilter, update);
            } else {
                await this.store.documents.updateOne(
                    { id: doc.id },
                    update,
                );
            }
            console.log(
                `[DocumentService] Invalidated legacy exact cache for ${latest.filename}; `
                + `sharedDocuments=${sharedDocIds.length} structureVersion=${EXACT_TEXT_STRUCTURE_VERSION}`
            );
        })().finally(() => this.exactCacheMigrations.delete(migrationKey));
        this.exactCacheMigrations.set(migrationKey, migration);
        return migration;
    }

    private async setCatalogStatus(
        docId: string,
        status: NonNullable<StoredDocument["catalogStatus"]>
    ): Promise<void> {
        await this.store.documents.updateOne(
            { id: docId },
            {
                $set: { catalogStatus: status, catalogUpdatedAt: new Date().toISOString() },
                ...(status === "failed" ? {} : { $unset: { catalogError: "" } }),
            }
        );
    }

    private async setProcessingProgress(
        docId: string,
        stage: NonNullable<StoredDocument["processingStage"]>,
        label: string,
        percent: number,
        current?: number,
        total?: number,
    ): Promise<void> {
        await this.store.documents.updateOne(
            { id: docId },
            {
                $set: {
                    processingStage: stage,
                    processingProgress: {
                        label,
                        percent: Math.max(0, Math.min(100, Math.round(percent))),
                        ...(current === undefined ? {} : { current }),
                        ...(total === undefined ? {} : { total }),
                    },
                },
            },
        );
    }

    private async setCatalogFailed(docId: string, reason: string): Promise<void> {
        await this.store.documents.updateOne(
            {
                id: docId,
                catalogStatus: { $ne: "completed" },
                "extractedMeta.sourceScope": { $ne: "full" },
            },
            {
                $set: {
                    catalogStatus: "failed",
                    catalogError: reason,
                    catalogUpdatedAt: new Date().toISOString(),
                },
            }
        );
    }

    async queueDocumentCatalog(docId: string, force = false): Promise<void> {
        if (this.catalogQueueing.has(docId)) return;
        this.catalogQueueing.add(docId);
        try {
            const doc = await this.store.documents.findOne({ id: docId });
            if (!doc) throw new NotFoundException("Document not found");
            if (!force && doc.catalogStatus === "completed" && doc.extractedMeta) return;
            if (!force && (doc.catalogStatus === "pending" || doc.catalogStatus === "processing")) {
                const queuedJob = await this.documentProcessor?.addCatalogJob?.({
                    docId: doc.id,
                    caseId: doc.workspaceCaseId || doc.caseId,
                    storagePath: doc.storagePath,
                    filename: doc.filename,
                    docType: doc.type || "document",
                    parseMode: "default",
                }).then(() => true).catch((err: any) => {
                    const message = String(err?.message || "").toLowerCase();
                    if (message.includes("job") && message.includes("exists")) return false;
                    throw err;
                });
                if (queuedJob !== undefined) return;
            }

            await this.setCatalogStatus(docId, "pending");
            await this.setProcessingProgress(docId, "catalog_queued", "等待轻量目录提取", 5);
            await this.documentProcessor.addCatalogJob(
                {
                    docId: doc.id,
                    caseId: doc.workspaceCaseId || doc.caseId,
                    storagePath: doc.storagePath,
                    filename: doc.filename,
                    docType: doc.type || "document",
                    parseMode: "default",
                },
                { force }
            );
        } catch (err: any) {
            const message = String(err?.message || "").toLowerCase();
            if (!(message.includes("job") && message.includes("exists"))) {
                await this.setCatalogFailed(docId, err?.message || "Failed to enqueue catalog extraction").catch(() => {});
                throw err;
            }
        } finally {
            this.catalogQueueing.delete(docId);
        }
    }

    private async isCancellationRequested(docId: string, parseMode: ParseMode): Promise<boolean> {
        if (typeof this.documentProcessor?.isCancellationRequested !== "function") {
            return false;
        }
        try {
            return await this.documentProcessor.isCancellationRequested(docId, parseMode);
        } catch {
            return false;
        }
    }

    private async throwIfCancelled(docId: string, parseMode: ParseMode): Promise<void> {
        if (await this.isCancellationRequested(docId, parseMode)) {
            throw new DocumentProcessingCancelledError("Document processing cancelled");
        }
    }

    async cancelDocumentProcessing(docId: string, reason: string, parseMode: ParseMode = "default"): Promise<void> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        if (this.getModeStatus(doc, parseMode) === "completed") return;

        await this.setModeFailed(docId, parseMode, reason);

        if (typeof this.documentProcessor?.requestCancellation === "function") {
            await this.documentProcessor.requestCancellation(docId, parseMode, reason);
        }
        if (typeof this.documentProcessor?.removeQueuedJob === "function") {
            try {
                await this.documentProcessor.removeQueuedJob(docId, parseMode);
            } catch (err: any) {
                console.warn(`[DocumentService] Failed removing queued job for ${docId} (${parseMode}): ${err?.message || err}`);
            }
        }
    }

    async ensureDocumentText(
        docId: string,
        options?: {
            parseMode?: ParseMode;
            maxWaitMs?: number;
            pollMs?: number;
            cancelOnTimeout?: boolean;
            indexForRag?: boolean;
            onProgress?: (progress: {
                stage?: StoredDocument["processingStage"];
                label?: string;
                percent?: number;
                current?: number;
                total?: number;
            }) => void | Promise<void>;
        }
    ): Promise<{ filename: string; text: string }> {
        const parseMode = options?.parseMode ?? "default";
        let doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        if (parseMode === "exact") {
            await this.ensureExactCacheVersion(doc);
            doc = await this.store.documents.findOne({ id: docId });
            if (!doc) throw new NotFoundException("Document not found");
        }

        const { text: bestAvailableText } = await this.readBestAvailableText(doc, parseMode);
        if (bestAvailableText) {
            if (parseMode === "default" && options?.indexForRag === true && doc.ragStatus !== "indexed") {
                await this.queueDocumentProcessing(docId, parseMode, { indexForRag: true });
            }
            return { filename: doc.filename, text: bestAvailableText };
        }

        const currentStatus = this.getModeStatus(doc, parseMode);
        if (currentStatus === "failed") {
            throw new HttpException(
                {
                    code: "TEXT_EXTRACTION_FAILED",
                    message: this.getModeError(doc, parseMode) || `Document text extraction failed (${parseMode})`,
                    parseMode
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        if (currentStatus !== "processing") {
            await this.queueDocumentProcessing(docId, parseMode, { indexForRag: options?.indexForRag === true });
        }

        return this.waitUntilDocumentReady(docId, {
            parseMode,
            maxWaitMs: options?.maxWaitMs,
            pollMs: options?.pollMs,
            cancelOnTimeout: options?.cancelOnTimeout,
            onProgress: options?.onProgress,
        });
    }

    async queueDocumentProcessing(docId: string, parseMode: ParseMode = "default", options?: { indexForRag?: boolean }): Promise<void> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const deepRequested = parseMode === "default" && options?.indexForRag === true;
        if (deepRequested) {
            await this.store.documents.updateOne(
                { id: docId },
                { $set: { deepRequestedAt: new Date().toISOString() } }
            );
            await this.setRagStatus(docId, "pending");
            await this.setProcessingProgress(docId, "text_extracting", "等待全文解析", 8);
        }

        const cached = await this.readCachedText(this.getTextCachePath(doc.storagePath, parseMode));
        if (cached && !deepRequested) return;

        const currentStatus = this.getModeStatus(doc, parseMode);
        if (currentStatus === "processing") return;

        if (currentStatus === "failed" && typeof this.documentProcessor?.removeQueuedJob === "function") {
            await this.documentProcessor.removeQueuedJob(docId, parseMode).catch((err: any) => {
                console.warn(`[DocumentService] Failed removing stale document job for ${docId}: ${err?.message || err}`);
            });
        }

        await this.setModeStatus(docId, parseMode, "pending");
        await this.clearModeError(docId, parseMode);
        try {
            await this.documentProcessor.addEmbeddingJob({
                docId: doc.id,
                caseId: doc.workspaceCaseId || doc.caseId,
                storagePath: doc.storagePath,
                filename: doc.filename,
                docType: doc.type ?? this.inferTypeFromFilename(doc.filename),
                parseMode,
                indexForRag: options?.indexForRag === true
            });
        } catch (err: any) {
            const message = String(err?.message || "");
            const duplicateJob = message.toLowerCase().includes("job") && message.toLowerCase().includes("exists");
            if (!duplicateJob) {
                if (deepRequested) await this.setRagStatus(docId, "not_indexed");
                await this.setModeFailed(docId, parseMode, err?.message || "Failed to enqueue document processing job");
                throw err;
            }
        }
    }

    async waitUntilDocumentReady(
        docId: string,
        options?: {
            parseMode?: ParseMode;
            maxWaitMs?: number;
            pollMs?: number;
            cancelOnTimeout?: boolean;
            onProgress?: (progress: {
                stage?: StoredDocument["processingStage"];
                label?: string;
                percent?: number;
                current?: number;
                total?: number;
            }) => void | Promise<void>;
        }
    ): Promise<{ filename: string; text: string }> {
        const parseMode = options?.parseMode ?? "default";
        const maxWaitMs = options?.maxWaitMs ?? DOCUMENT_READY_TIMEOUT_MS;
        const pollMs = options?.pollMs ?? DOCUMENT_READY_POLL_MS;
        const deadline = Date.now() + maxWaitMs;
        const waitSeconds = Math.max(1, Math.ceil(maxWaitMs / 1000));
        let lastProgressSignature = "";

        while (Date.now() < deadline) {
            const doc = await this.store.documents.findOne({ id: docId });
            if (!doc) throw new NotFoundException("Document not found");

            const progress = doc.processingProgress;
            const progressSnapshot = {
                stage: doc.processingStage,
                label: progress?.label,
                percent: progress?.percent,
                current: progress?.current,
                total: progress?.total,
            };
            const progressSignature = JSON.stringify(progressSnapshot);
            if (options?.onProgress && progressSignature !== lastProgressSignature) {
                lastProgressSignature = progressSignature;
                await options.onProgress(progressSnapshot);
            }

            const { text } = await this.readBestAvailableText(doc, parseMode);
            if (text) {
                return { filename: doc.filename, text };
            }

            if (this.getModeStatus(doc, parseMode) === "failed") {
                throw new HttpException(
                    {
                        code: "TEXT_EXTRACTION_FAILED",
                        message: this.getModeError(doc, parseMode) || "Document text extraction failed",
                        parseMode
                    },
                    HttpStatus.UNPROCESSABLE_ENTITY
                );
            }

            if (this.getModeStatus(doc, parseMode) === "completed") {
                throw new HttpException(
                    {
                        code: "TEXT_EXTRACTION_FAILED",
                        message: this.getModeError(doc, parseMode) || "Document text cache is missing after completion",
                        parseMode
                    },
                    HttpStatus.UNPROCESSABLE_ENTITY
                );
            }

            await sleep(pollMs);
        }

        const reason = `Cancelled by chat timeout (${waitSeconds}s)`;
        if (options?.cancelOnTimeout) {
            await this.cancelDocumentProcessing(docId, reason, parseMode);
        }

        throw new HttpException(
            {
                code: "DOCUMENT_PROCESSING_TIMEOUT",
                message: `Document text is still processing after waiting ${waitSeconds} seconds`,
                parseMode
            },
            HttpStatus.REQUEST_TIMEOUT
        );
    }

    private async runCommand(command: string, args: string[], context: string): Promise<void> {
        try {
            await globalSubprocessLimiter.run(command, () =>
                execFileAsync(command, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 })
            );
        } catch (err: any) {
            const stderr = String(err?.stderr || "").trim();
            const suffix = stderr ? `: ${stderr}` : "";
            throw new Error(`${context} failed (${command})${suffix}`);
        }
    }

    private async runCommandOutput(command: string, args: string[], context: string): Promise<string> {
        try {
            const result = await globalSubprocessLimiter.run(command, () =>
                execFileAsync(command, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 })
            );
            return String(result.stdout || "");
        } catch (err: any) {
            const stderr = String(err?.stderr || "").trim();
            throw new Error(`${context} failed (${command})${stderr ? `: ${stderr}` : ""}`);
        }
    }

    private async extractTextWithAgentVisionFallback(
        localPath: string,
        filename: string,
        options?: { cancellationCheck?: () => Promise<boolean>; includePageMarkers?: boolean }
    ): Promise<string> {
        const ext = path.extname(filename).toLowerCase();
        const directMimeTypes: Record<string, string> = {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
            ".gif": "image/gif",
        };
        let tempDir = "";
        let images: Array<{ filePath: string; mimeType: string }> = [];

        try {
            if (ext === ".pdf") {
                tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "flowmind-vision-ocr-"));
                const outputPrefix = path.join(tempDir, "page");
                await this.runCommand(
                    "pdftoppm",
                    ["-jpeg", "-r", "110", localPath, outputPrefix],
                    "Vision OCR page rendering"
                );
                const entries = (await fs.readdir(tempDir))
                    .filter(name => name.startsWith("page-") && name.endsWith(".jpg"))
                    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
                images = entries.map(name => ({ filePath: path.join(tempDir, name), mimeType: "image/jpeg" }));
            } else if (directMimeTypes[ext]) {
                images = [{ filePath: localPath, mimeType: directMimeTypes[ext] }];
            } else {
                throw new Error(`Vision OCR fallback does not support ${ext || "this file type"}`);
            }
            if (images.length === 0) throw new Error("Vision OCR page rendering produced no images");

            const pageTexts: string[] = new Array(images.length);
            const failedPages: Array<{ pageNumber: number; reason: string }> = [];
            const fallbackConfig = resolveDocumentVisionFallbackConfig();
            const fallbackDeadline = Date.now() + fallbackConfig.budgetMs;
            let nextIndex = 0;
            let readablePages = 0;
            let transportFailuresBeforeFirstSuccess = 0;
            let circuitReason = "";
            const workerCount = Math.min(fallbackConfig.concurrency, images.length);
            await Promise.all(Array.from({ length: workerCount }, async () => {
                while (true) {
                    if (circuitReason) return;
                    if (Date.now() >= fallbackDeadline) {
                        circuitReason = `budget_exhausted_after_${fallbackConfig.budgetMs}ms`;
                        return;
                    }
                    const index = nextIndex;
                    nextIndex += 1;
                    if (index >= images.length) return;
                    if (await options?.cancellationCheck?.()) {
                        throw new DocumentProcessingCancelledError("Document processing cancelled");
                    }
                    const image = images[index]!;
                    const pageMarker = options?.includePageMarkers === false
                        ? ""
                        : `${PAGE_SEPARATOR_PREFIX}:${index + 1}§§>\n`;
                    try {
                        const response = await retryWithBackoff(async () => {
                            const result = await this.agentClientService.extractDocumentVisionText({
                                filename: `${path.parse(filename).name}-page-${index + 1}${path.extname(image.filePath)}`,
                                mimeType: image.mimeType,
                                imageBase64: (await fs.readFile(image.filePath)).toString("base64"),
                                pageNumber: index + 1,
                                totalPages: images.length,
                            });
                            if (!hasMeaningfulExtractedText(result?.text || "")) {
                                throw new Error(`Vision OCR returned empty text for page ${index + 1}`);
                            }
                            return result;
                        }, fallbackConfig.attempts, 500);
                        pageTexts[index] = `${pageMarker}${response.text.trim()}`;
                        readablePages += 1;
                    } catch (error: any) {
                        if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) {
                            throw error;
                        }
                        failedPages.push({
                            pageNumber: index + 1,
                            reason: String(error?.message || error).slice(0, 1_000),
                        });
                        pageTexts[index] = `${pageMarker}${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                        console.warn(
                            `[DocumentOCR] legal_vision_page_failed file=${filename} page=${index + 1}/${images.length} `
                            + `attempts=${fallbackConfig.attempts} error=${error?.message || error}`,
                        );
                        if (readablePages === 0 && isVisionTransportFailure(error)) {
                            transportFailuresBeforeFirstSuccess += 1;
                            if (transportFailuresBeforeFirstSuccess >= fallbackConfig.transportFailureThreshold) {
                                circuitReason = `transport_failure_threshold_${fallbackConfig.transportFailureThreshold}`;
                            }
                        }
                    }
                }
            }));
            if (circuitReason) {
                for (let index = 0; index < images.length; index += 1) {
                    if (pageTexts[index]) continue;
                    const pageMarker = options?.includePageMarkers === false
                        ? ""
                        : `${PAGE_SEPARATOR_PREFIX}:${index + 1}§§>\n`;
                    failedPages.push({ pageNumber: index + 1, reason: circuitReason });
                    pageTexts[index] = `${pageMarker}${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                }
                console.warn(
                    `[DocumentOCR] legal_vision_circuit_open file=${filename} reason=${circuitReason} `
                    + `readablePages=${readablePages} attemptedPages=${nextIndex}/${images.length}`,
                );
            }
            const joinedText = pageTexts.join("\n\n");
            if (!hasMeaningfulExtractedText(joinedText)) {
                throw new Error(
                    `Vision OCR fallback produced no readable pages; failedPages=${failedPages.map(page => page.pageNumber).join(",") || "all"}`,
                );
            }
            if (failedPages.length > 0) {
                console.warn(
                    `[DocumentOCR] legal_vision_partial_success file=${filename} readablePages=${images.length - failedPages.length} `
                    + `failedPages=${failedPages.map(page => page.pageNumber).join(",")}`,
                );
            }
            return joinedText;
        } finally {
            if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
        }
    }

    private async extractTextWithOcrFallback(
        localPath: string,
        filename: string,
        prompt?: string,
        options?: { cancellationCheck?: () => Promise<boolean>; includePageMarkers?: boolean }
    ): Promise<string> {
        const resolvedPrompt = prompt || await this.getDocumentOcrPrompt();
        const primaryStartedAt = Date.now();
        try {
            const text = await extractTextWithDocumentOcr(localPath, filename, resolvedPrompt, options);
            if (hasMeaningfulExtractedText(text)) return text;
            throw new Error(`${getDocumentOcrProvider()} OCR returned empty text`);
        } catch (primaryError: any) {
            if (primaryError instanceof DocumentProcessingCancelledError || primaryError?.message?.includes("cancelled")) {
                throw primaryError;
            }
            const primaryStatus = errorHttpStatus(primaryError);
            const primaryTransportCode = errorTransportCode(primaryError);
            const primaryRetryable = isRetryableHttpStatus(primaryStatus);
            console.warn(
                `[DocumentOCR] primary_failed provider=${getDocumentOcrProvider()} status=${primaryStatus ?? "unknown"} `
                + `transportCode=${primaryTransportCode ?? "unknown"} retryable=${primaryRetryable} `
                + `elapsedMs=${Date.now() - primaryStartedAt} file=${filename} error=${primaryError?.message || primaryError}; `
                + "trying legal-vision through agent TCP"
            );
            const fallbackStartedAt = Date.now();
            try {
                return await this.extractTextWithAgentVisionFallback(localPath, filename, options);
            } catch (fallbackError: any) {
                const fallbackStatus = errorHttpStatus(fallbackError);
                const fallbackTransportCode = errorTransportCode(fallbackError);
                console.warn(
                    `[DocumentOCR] fallback_failed provider=legal-vision status=${fallbackStatus ?? "unknown"} `
                    + `transportCode=${fallbackTransportCode ?? "unknown"} elapsedMs=${Date.now() - fallbackStartedAt} `
                    + `file=${filename} primaryStatus=${primaryStatus ?? "unknown"} `
                    + `primaryTransportCode=${primaryTransportCode ?? "unknown"} error=${fallbackError?.message || fallbackError}`
                );
                throw new DocumentOcrProviderChainError(
                    primaryStatus,
                    fallbackStatus,
                    primaryRetryable,
                    `${getDocumentOcrProvider()} OCR failed: ${primaryError?.message || primaryError}; legal-vision fallback failed: ${fallbackError?.message || fallbackError}`
                );
            }
        }
    }

    private async convertOfficeToPdf(inputPath: string, outDir: string): Promise<string> {
        await this.runCommand(
            "soffice",
            ["--headless", "--convert-to", "pdf", "--outdir", outDir, inputPath],
            "LibreOffice conversion"
        );

        const expected = path.join(outDir, `${path.parse(inputPath).name}.pdf`);
        try {
            await fs.access(expected);
            return expected;
        } catch {
            const entries = await fs.readdir(outDir);
            const pdfFiles = entries.filter(name => name.toLowerCase().endsWith(".pdf"));
            if (pdfFiles.length === 0) {
                throw new Error(`No PDF output found after converting ${path.basename(inputPath)}`);
            }
            if (pdfFiles.length === 1) {
                return path.join(outDir, pdfFiles[0]!);
            }
            const stats = await Promise.all(pdfFiles.map(async name => {
                const fullPath = path.join(outDir, name);
                const stat = await fs.stat(fullPath);
                return { fullPath, mtimeMs: stat.mtimeMs };
            }));
            stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
            return stats[0]!.fullPath;
        }
    }

    async rebuildExactDocumentText(docId: string): Promise<void> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        await this.documentProcessor.removeQueuedJob(docId, "exact").catch(() => undefined);
        await this.documentProcessor.clearCancellation(docId, "exact").catch(() => undefined);
        await fs.rm(this.getTextCachePath(doc.storagePath, "exact"), { force: true });
        await fs.rm(this.getLayoutCachePath(doc.storagePath), { force: true });
        const sharedFilter = doc.contentHash
            ? { lawyerId: doc.lawyerId, contentHash: doc.contentHash, storagePath: doc.storagePath }
            : { id: doc.id };
        const sharedDocuments = await this.store.documents.find(sharedFilter).project({ id: 1 }).toArray();
        const sharedDocIds = sharedDocuments.map(candidate => candidate.id).filter(Boolean);
        await this.store.documentTextChunks.deleteMany({ docId: { $in: sharedDocIds }, parseMode: "exact" });
        await this.store.documents.updateMany(
            sharedFilter,
            {
                $set: {
                    "parseVersionByMode.exact": EXACT_TEXT_STRUCTURE_VERSION,
                    "parseStatusByMode.exact": "pending",
                },
                $unset: {
                    "parseErrorByMode.exact": "",
                    "extractionAuditByMode.exact": "",
                },
            },
        );
        await this.queueDocumentProcessing(docId, "exact");
    }

    private async convertOfficeToDocx(inputPath: string, outDir: string): Promise<string> {
        await this.runCommand(
            "soffice",
            ["--headless", "--convert-to", "docx", "--outdir", outDir, inputPath],
            "LibreOffice DOCX conversion"
        );
        const expected = path.join(outDir, `${path.parse(inputPath).name}.docx`);
        try {
            await fs.access(expected);
            return expected;
        } catch {
            const candidates = (await fs.readdir(outDir)).filter(name => name.toLowerCase().endsWith(".docx"));
            if (candidates.length !== 1) throw new Error(`No unambiguous DOCX output found after converting ${path.basename(inputPath)}`);
            return path.join(outDir, candidates[0]!);
        }
    }

    private officeGraphicExtension(contentType: string): string | null {
        const normalized = contentType.toLocaleLowerCase();
        const extensions: Record<string, string> = {
            "image/png": ".png",
            "image/jpeg": ".jpg",
            "image/jpg": ".jpg",
            "image/gif": ".gif",
            "image/webp": ".webp",
            "image/bmp": ".bmp",
            "image/tiff": ".tiff",
            "image/x-wmf": ".wmf",
            "image/wmf": ".wmf",
            "image/x-emf": ".emf",
            "image/emf": ".emf",
        };
        return extensions[normalized] || null;
    }

    private async extractOfficeNativeText(
        docId: string,
        filePath: string,
        filename: string,
        parseMode: ParseMode,
    ): Promise<string> {
        const startedAt = Date.now();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-office-native-${docId}-`));
        try {
            const docxPath = path.extname(filename).toLowerCase() === ".doc"
                ? await this.convertOfficeToDocx(filePath, tempDir)
                : filePath;
            const buffer = await fs.readFile(docxPath);
            const images: any[] = [];
            const convertImage = mammoth.images.imgElement((image: any) => {
                const marker = `flowmind-embedded://${images.length}`;
                images.push(image);
                return Promise.resolve({ src: marker });
            });
            const result = await mammoth.convertToHtml(
                { buffer },
                { styleMap: ["u => u", ...OFFICE_TRANSLATION_STYLE_MAP], convertImage },
            );

            const embeddedText = new Map<string, string>();
            const failures: OfficeGraphicOcrFailure[] = [];
            const policySkippedObjectIds: string[] = [];
            const ocrCompletedObjectIds: string[] = [];
            const textDetectedObjectIds: string[] = [];
            const settledObjectIds = new Set<string>();
            let ocrCompletedCount = 0;
            let graphicTextDetectedCount = 0;
            let eligibleGraphicCount = 0;
            let ocrRequestCount = 0;
            let ocrInputBytes = 0;
            let deduplicatedInputCount = 0;
            let circuitBreakerReason = "";
            let circuitBreakerPrimaryStatus: number | undefined;
            let circuitBreakerFallbackStatus: number | undefined;
            const objectCount = Math.min(images.length, OFFICE_GRAPHICS_OCR_MAX_OBJECTS);
            if (objectCount < images.length) {
                for (let index = objectCount; index < images.length; index += 1) {
                    failures.push({
                        objectId: `graphic-object-${index + 1}`,
                        reason: `not attempted because OFFICE_GRAPHICS_OCR_MAX_OBJECTS=${OFFICE_GRAPHICS_OCR_MAX_OBJECTS}`,
                    });
                    settledObjectIds.add(`graphic-object-${index + 1}`);
                }
            }
            type PreparedGraphic = {
                index: number;
                objectIds: string[];
                indexes: number[];
                filePath: string;
                filename: string;
                byteLength: number;
            };
            const uniqueByHash = new Map<string, PreparedGraphic>();
            let nextPrepareIndex = 0;
            const prepareWorker = async () => {
                while (nextPrepareIndex < objectCount) {
                    const index = nextPrepareIndex;
                    nextPrepareIndex += 1;
                    const image = images[index]!;
                    const objectId = `graphic-object-${index + 1}`;
                    try {
                        const buffer = Buffer.from(await image.read("base64"), "base64");
                        if (buffer.length < OFFICE_GRAPHICS_OCR_MIN_BYTES) {
                            policySkippedObjectIds.push(objectId);
                            settledObjectIds.add(objectId);
                            continue;
                        }
                        const extension = this.officeGraphicExtension(String(image.contentType || ""));
                        if (!extension) {
                            failures.push({ objectId, reason: `unsupported content type ${String(image.contentType || "unknown")}` });
                            settledObjectIds.add(objectId);
                            continue;
                        }
                        eligibleGraphicCount += 1;
                        const hash = crypto.createHash("sha256").update(buffer).digest("hex");
                        const duplicate = uniqueByHash.get(hash);
                        if (duplicate) {
                            duplicate.objectIds.push(objectId);
                            duplicate.indexes.push(index);
                            deduplicatedInputCount += 1;
                            continue;
                        }
                        const basename = `embedded-${String(index + 1).padStart(3, "0")}`;
                        const sourcePath = path.join(tempDir, `${basename}${extension}`);
                        await fs.writeFile(sourcePath, buffer);
                        let filePath = sourcePath;
                        let graphicFilename = path.basename(sourcePath);
                        if (extension === ".wmf" || extension === ".emf") {
                            await this.runCommand(
                                "soffice",
                                ["--headless", "--convert-to", "png", "--outdir", tempDir, sourcePath],
                                "Embedded vector image conversion",
                            );
                            filePath = path.join(tempDir, `${basename}.png`);
                            await fs.access(filePath);
                            graphicFilename = path.basename(filePath);
                        }
                        uniqueByHash.set(hash, {
                            index,
                            objectIds: [objectId],
                            indexes: [index],
                            filePath,
                            filename: graphicFilename,
                            byteLength: buffer.length,
                        });
                    } catch (error: any) {
                        if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) throw error;
                        failures.push({ objectId, reason: String(error?.message || error).slice(0, 1_000) });
                        settledObjectIds.add(objectId);
                    }
                }
            };
            await Promise.all(Array.from(
                { length: Math.min(OFFICE_GRAPHICS_OCR_CONCURRENCY, Math.max(1, objectCount)) },
                () => prepareWorker(),
            ));

            const prepared = Array.from(uniqueByHash.values()).sort((left, right) => left.index - right.index);
            const batches: PreparedGraphic[][] = [];
            const batchSize = getDocumentOcrProvider() === "gemini" ? OFFICE_GRAPHICS_OCR_BATCH_SIZE : 1;
            for (let index = 0; index < prepared.length; index += batchSize) {
                batches.push(prepared.slice(index, index + batchSize));
            }
            const resolvedPrompt = await this.getDocumentOcrPrompt();
            let nextBatchIndex = 0;
            let terminalBatchPrimaryFailure: { error: any; status: number | undefined } | null = null;
            const recordText = (graphic: PreparedGraphic, text: string) => {
                for (let aliasIndex = 0; aliasIndex < graphic.objectIds.length; aliasIndex += 1) {
                    const objectId = graphic.objectIds[aliasIndex]!;
                    const originalIndex = graphic.indexes[aliasIndex]!;
                    ocrCompletedCount += 1;
                    ocrCompletedObjectIds.push(objectId);
                    settledObjectIds.add(objectId);
                    if (text) {
                        embeddedText.set(`flowmind-embedded://${originalIndex}`, text);
                        graphicTextDetectedCount += 1;
                        textDetectedObjectIds.push(objectId);
                    }
                }
            };
            const recordFailure = (graphic: PreparedGraphic, error: any) => {
                for (const objectId of graphic.objectIds) {
                    failures.push({ objectId, reason: String(error?.message || error).slice(0, 1_000) });
                    settledObjectIds.add(objectId);
                }
                if (error?.retryable === false && !circuitBreakerReason) {
                    const trigger = graphic.objectIds[0]!;
                    circuitBreakerReason = `non-retryable provider chain failure from ${trigger}`;
                    circuitBreakerPrimaryStatus = Number.isFinite(error?.primaryStatus) ? Number(error.primaryStatus) : undefined;
                    circuitBreakerFallbackStatus = Number.isFinite(error?.fallbackStatus) ? Number(error.fallbackStatus) : undefined;
                    console.error(
                        `[DocumentOCR] circuit_breaker_open docId=${docId} trigger=${trigger} `
                        + `primaryStatus=${error?.primaryStatus ?? "unknown"} fallbackStatus=${error?.fallbackStatus ?? "unknown"}`
                    );
                }
            };
            const batchWorker = async () => {
                while (nextBatchIndex < batches.length) {
                    if (circuitBreakerReason) return;
                    const batch = batches[nextBatchIndex++]!;
                    const batchIds = batch.map(graphic => graphic.objectIds[0]!);
                    let batchResults: Record<string, string> = {};
                    if (batch.length > 1 && resolvedPrompt && !terminalBatchPrimaryFailure) {
                        try {
                            ocrRequestCount += 1;
                            ocrInputBytes += batch.reduce((sum, graphic) => sum + graphic.byteLength, 0);
                            batchResults = await extractTextWithDocumentOcrBatch(
                                batch.map(graphic => ({
                                    id: graphic.objectIds[0]!,
                                    localPath: graphic.filePath,
                                    filename: graphic.filename,
                                })),
                                resolvedPrompt,
                                { cancellationCheck: async () => this.isCancellationRequested(docId, parseMode) },
                            );
                        } catch (batchError: any) {
                            if (batchError instanceof DocumentProcessingCancelledError || batchError?.message?.includes("cancelled")) throw batchError;
                            const primaryStatus = errorHttpStatus(batchError);
                            const primaryRetryable = isRetryableHttpStatus(primaryStatus);
                            console.warn(
                                `[DocumentOCR] graphic_batch_failed docId=${docId} objects=${batchIds.join(",")} `
                                + `status=${primaryStatus ?? "unknown"} retryable=${primaryRetryable}; `
                                + `${primaryRetryable ? "retrying objects individually" : "bypassing the failed primary channel"}`
                            );
                            if (!primaryRetryable) terminalBatchPrimaryFailure = { error: batchError, status: primaryStatus };
                        }
                    }

                    for (const graphic of batch) {
                        if (circuitBreakerReason) return;
                        const resultId = graphic.objectIds[0]!;
                        let text = String(batchResults[resultId] || "").trim();
                        try {
                            if (!hasMeaningfulExtractedText(text)) {
                                ocrRequestCount += 1;
                                ocrInputBytes += graphic.byteLength;
                                const fallbackOptions = {
                                    cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                                    includePageMarkers: false,
                                };
                                if (terminalBatchPrimaryFailure) {
                                    try {
                                        text = await this.extractTextWithAgentVisionFallback(
                                            graphic.filePath,
                                            graphic.filename,
                                            fallbackOptions,
                                        );
                                    } catch (fallbackError: any) {
                                        throw new DocumentOcrProviderChainError(
                                            terminalBatchPrimaryFailure.status,
                                            errorHttpStatus(fallbackError),
                                            false,
                                            `${getDocumentOcrProvider()} batch OCR failed: ${terminalBatchPrimaryFailure.error?.message || terminalBatchPrimaryFailure.error}; `
                                            + `legal-vision fallback failed: ${fallbackError?.message || fallbackError}`,
                                        );
                                    }
                                } else {
                                    text = await this.extractTextWithOcrFallback(
                                        graphic.filePath,
                                        graphic.filename,
                                        resolvedPrompt,
                                        fallbackOptions,
                                    );
                                }
                            }
                            recordText(graphic, hasMeaningfulExtractedText(text) ? text.trim() : "");
                        } catch (error: any) {
                            if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) throw error;
                            recordFailure(graphic, error);
                        }
                    }
                }
            };
            await Promise.all(Array.from(
                { length: Math.min(OFFICE_GRAPHICS_OCR_CONCURRENCY, Math.max(1, batches.length)) },
                () => batchWorker(),
            ));

            if (circuitBreakerReason) {
                for (let index = 0; index < objectCount; index += 1) {
                    const objectId = `graphic-object-${index + 1}`;
                    if (settledObjectIds.has(objectId)) continue;
                    failures.push({ objectId, reason: `not attempted: ${circuitBreakerReason}` });
                    settledObjectIds.add(objectId);
                }
            }

            let text = mammothHtmlToTranslationText(result.value, embeddedText);
            const buildExtractionAudit = (status: "passed" | "failed"): TranslationSourceExtractionAudit => ({
                version: 1,
                docId,
                filename,
                parseMode: "exact",
                strategy: "office_native_with_graphics_ocr",
                status,
                inputObjectCount: images.length,
                eligibleInputCount: eligibleGraphicCount,
                ocrRequestCount,
                ocrInputBytes,
                deduplicatedInputCount,
                completedInputIds: [...ocrCompletedObjectIds].sort(),
                textDetectedInputIds: [...textDetectedObjectIds].sort(),
                skippedByPolicyInputIds: [...policySkippedObjectIds].sort(),
                failedInputIds: failures.map(failure => failure.objectId).sort(),
                failures: failures.map(failure => ({ inputId: failure.objectId, reason: failure.reason })),
                circuitBreakerOpened: Boolean(circuitBreakerReason),
                ...(circuitBreakerPrimaryStatus != null ? { primaryStatus: circuitBreakerPrimaryStatus } : {}),
                ...(circuitBreakerFallbackStatus != null ? { fallbackStatus: circuitBreakerFallbackStatus } : {}),
                retryable: !circuitBreakerReason,
                sourceCharacterCount: text.length,
                checkedAt: new Date().toISOString(),
            });

            console.log(
                `[DocumentService] Office graphic extraction audit docId=${docId} objects=${images.length} `
                + `eligible=${eligibleGraphicCount} ocrCompleted=${ocrCompletedCount} graphicTextDetected=${graphicTextDetectedCount} `
                + `ocrRequests=${ocrRequestCount} ocrInputBytes=${ocrInputBytes} deduplicated=${deduplicatedInputCount} `
                + `policySkipped=${policySkippedObjectIds.length} `
                + `failed=${failures.length} circuitBreaker=${circuitBreakerReason ? "open" : "closed"} `
                + `policySkippedObjectIds=${policySkippedObjectIds.join(",") || "none"} `
                + `failedObjectIds=${failures.map(failure => failure.objectId).join(",") || "none"}`
            );
            if (failures.length > 0) {
                const extractionAudit = buildExtractionAudit("failed");
                await this.setExactExtractionAudit(docId, extractionAudit).catch((auditError: any) => {
                    console.warn(`[DocumentService] Failed to persist exact extraction audit for ${docId}: ${auditError?.message || auditError}`);
                });
                throw new OfficeGraphicOcrIncompleteError(failures, images.length, eligibleGraphicCount, extractionAudit);
            }

            if (!hasMeaningfulExtractedText(text)) {
                const raw = await mammoth.extractRawText({ buffer });
                if (!hasMeaningfulExtractedText(raw.value)) throw new Error("Office native extraction returned empty text");
                text = raw.value;
            }
            await this.setExactExtractionAudit(docId, buildExtractionAudit("passed")).catch((auditError: any) => {
                console.warn(`[DocumentService] Failed to persist exact extraction audit for ${docId}: ${auditError?.message || auditError}`);
            });
            console.log(
                `[DocumentService] Office native exact extraction finished docId=${docId} bodyChars=${text.length} `
                + `graphicObjects=${images.length} graphicOcr=${ocrCompletedCount} graphicTextDetected=${graphicTextDetectedCount} `
                + `elapsedMs=${Date.now() - startedAt}`
            );
            return text;
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    }

    private async splitPdfToPagePdfs(pdfPath: string, outPrefix: string): Promise<string[]> {
        const outPattern = `${outPrefix}-%d.pdf`;
        await this.runCommand(
            "pdfseparate",
            [pdfPath, outPattern],
            "PDF page splitting"
        );

        const dir = path.dirname(outPrefix);
        const prefix = `${path.basename(outPrefix)}-`;
        const entries = await fs.readdir(dir);
        const pageFiles = entries
            .filter(name => name.startsWith(prefix) && name.toLowerCase().endsWith(".pdf"))
            .sort((a, b) => {
                const pageA = Number.parseInt(a.slice(prefix.length).replace(/\.pdf$/i, ""), 10);
                const pageB = Number.parseInt(b.slice(prefix.length).replace(/\.pdf$/i, ""), 10);
                if (Number.isNaN(pageA) || Number.isNaN(pageB)) return a.localeCompare(b);
                return pageA - pageB;
            })
            .map(name => path.join(dir, name));

        if (pageFiles.length === 0) {
            throw new Error(`No split PDF pages were produced for ${path.basename(pdfPath)}`);
        }
        return pageFiles;
    }

    private async extractStructuredPdfLayout(
        docId: string,
        filename: string,
        pagePdfs: string[],
        parseMode: ParseMode,
        seedPages: Array<TranslationLayoutPage | undefined> = [],
        resolvedPrompt?: string,
    ): Promise<{
        layout?: TranslationLayoutDocument;
        failures: OfficeGraphicOcrFailure[];
        requestCount: number;
        completedInputIds: string[];
        inputDurationMs: Record<string, number>;
    }> {
        const completeSeed = pagePdfs.length > 0
            && pagePdfs.every((_, index) => Boolean(seedPages[index]?.blocks.length));
        if (completeSeed) {
            return {
                layout: {
                    version: 1,
                    docId,
                    filename,
                    source: "gemini_layout",
                    pages: seedPages.map((page, index) => ({ ...page!, pageNumber: index + 1 })),
                },
                failures: [],
                requestCount: 0,
                completedInputIds: pagePdfs.map((_, index) => `page-${index + 1}`),
                inputDurationMs: {},
            };
        }

        if (getDocumentOcrProvider() !== "gemini") {
            console.warn(
                `[DocumentLayout] Structured PDF layout unavailable docId=${docId} `
                + `provider=${getDocumentOcrProvider()}`,
            );
            return {
                failures: [],
                requestCount: 0,
                completedInputIds: [],
                inputDurationMs: {},
            };
        }
        const layoutPrompt = resolvedPrompt || await this.getDocumentLayoutOcrPrompt();
        if (!layoutPrompt) {
            console.warn(`[DocumentLayout] Structured PDF layout prompt unavailable docId=${docId}`);
            return {
                failures: [],
                requestCount: 0,
                completedInputIds: [],
                inputDurationMs: {},
            };
        }

        const result = await extractCompletePdfLayoutPages(pagePdfs, layoutPrompt, {
            seedPages,
            cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
            onProgress: async (completed, total) => {
                console.log(`[DocumentLayout] progress docId=${docId} completed=${completed}/${total}`);
                await this.setProcessingProgress(
                    docId,
                    "text_extracting",
                    `Preserving PDF page layout ${completed}/${total}`,
                    55 + (completed / Math.max(1, total)) * 10,
                    completed,
                    total,
                ).catch(() => undefined);
            },
        });
        const complete = result.failures.length === 0
            && result.pages.length === pagePdfs.length
            && result.pages.every(page => Boolean(page?.blocks.length));
        console.log(
            `[DocumentLayout] complete docId=${docId} pages=${result.completedInputIds.length}/${pagePdfs.length} `
            + `requests=${result.requestCount} failures=${result.failures.map(failure => failure.objectId).join(",") || "none"}`,
        );
        return {
            ...(complete
                ? {
                    layout: {
                        version: 1 as const,
                        docId,
                        filename,
                        source: "gemini_layout" as const,
                        pages: result.pages.map((page, index) => ({ ...page!, pageNumber: index + 1 })),
                    },
                }
                : {}),
            failures: result.failures,
            requestCount: result.requestCount,
            completedInputIds: result.completedInputIds,
            inputDurationMs: result.inputDurationMs,
        };
    }

    private async refineFigureLayoutPages(
        docId: string,
        pagePdfs: string[],
        pages: TranslationLayoutPage[],
        layoutPrompt: string,
        parseMode: ParseMode,
    ): Promise<{
        pages: TranslationLayoutPage[];
        requestCount: number;
        inputDurationMs: Record<string, number>;
    }> {
        const candidates = pages
            .map((page, index) => {
                const figureBlocks = page.blocks.filter(block => block.kind === "figure");
                const figureTop = Math.min(...figureBlocks.map(block => block.box2d[0]));
                const figureLeft = Math.min(...figureBlocks.map(block => block.box2d[1]));
                const figureBottom = Math.max(...figureBlocks.map(block => block.box2d[2]));
                const figureRight = Math.max(...figureBlocks.map(block => block.box2d[3]));
                const cropPadding = 70;
                const refinementCropBox: TranslationLayoutBox = figureBlocks.length > 0
                    ? [
                        Math.max(0, figureTop - cropPadding),
                        Math.max(0, figureLeft - cropPadding),
                        Math.min(1000, figureBottom + cropPadding),
                        Math.min(1000, figureRight + cropPadding),
                    ]
                    : [0, 0, 1000, 1000];
                return {
                    page,
                    pageIndex: index,
                    figureBlocks,
                    refinementCropBox,
                    normalizationRotation: resolveTranslatedFigureNormalizationRotation(page.blocks),
                };
            })
            .filter(candidate => {
                const labels = candidate.page.blocks.filter(block =>
                    block.kind === "figure_text" && block.translate
                );
                return candidate.figureBlocks.length > 0 && labels.length >= 3;
            });
        if (candidates.length === 0) {
            return { pages, requestCount: 0, inputDurationMs: {} };
        }

        const refinedPages = [...pages];
        const inputDurationMs: Record<string, number> = {};
        let requestCount = 0;
        let nextCandidateIndex = 0;
        const workers = Array.from(
            { length: Math.min(2, candidates.length) },
            async () => {
                while (true) {
                    const candidateIndex = nextCandidateIndex;
                    nextCandidateIndex += 1;
                    if (candidateIndex >= candidates.length) return;
                    const candidate = candidates[candidateIndex]!;
                    const inputId = `page-${candidate.pageIndex + 1}`;
                    const startedAt = Date.now();
                    const pagePdf = pagePdfs[candidate.pageIndex]!;
                    const refinementPrefix = path.join(
                        path.dirname(pagePdf),
                        `figure-refinement-${candidate.pageIndex + 1}`,
                    );
                    const sourcePng = `${refinementPrefix}.png`;
                    const normalizedPng = `${refinementPrefix}-normalized.png`;
                    const enlargedPng = `${refinementPrefix}-normalized-enlarged.png`;
                    const enhancedPng = `${refinementPrefix}-normalized-enhanced.png`;
                    try {
                        await this.throwIfCancelled(docId, parseMode);
                        await this.runCommand(
                            "pdftoppm",
                            ["-png", "-singlefile", "-r", "180", pagePdf, refinementPrefix],
                            `Figure coordinate audit render page ${candidate.pageIndex + 1}`,
                        );
                        const metadata = await sharp(sourcePng).metadata();
                        if (!metadata.width || !metadata.height) {
                            throw new Error("Figure coordinate audit render has no readable dimensions");
                        }
                        const [cropYMin, cropXMin, cropYMax, cropXMax] = candidate.refinementCropBox;
                        const cropLeft = Math.max(0, Math.floor((cropXMin / 1000) * metadata.width));
                        const cropTop = Math.max(0, Math.floor((cropYMin / 1000) * metadata.height));
                        const cropRight = Math.min(metadata.width, Math.ceil((cropXMax / 1000) * metadata.width));
                        const cropBottom = Math.min(metadata.height, Math.ceil((cropYMax / 1000) * metadata.height));
                        let refinementImage = sharp(sourcePng).extract({
                            left: cropLeft,
                            top: cropTop,
                            width: cropRight - cropLeft,
                            height: cropBottom - cropTop,
                        });
                        if (candidate.normalizationRotation) {
                            refinementImage = refinementImage.rotate(
                                candidate.normalizationRotation,
                                { background: "#ffffff" },
                            );
                        }
                        await refinementImage.png().toFile(normalizedPng);
                        const normalizedMetadata = await sharp(normalizedPng).metadata();
                        if (!normalizedMetadata.width || !normalizedMetadata.height) {
                            throw new Error("Normalized figure audit has no readable dimensions");
                        }
                        await sharp(normalizedPng)
                            .resize({
                                width: Math.max(1, Math.round(normalizedMetadata.width * 1.35)),
                                height: Math.max(1, Math.round(normalizedMetadata.height * 1.35)),
                                fit: "fill",
                                kernel: sharp.kernel.lanczos3,
                            })
                            .sharpen()
                            .png()
                            .toFile(enlargedPng);
                        await sharp(normalizedPng)
                            .resize({
                                width: Math.max(1, Math.round(normalizedMetadata.width * 1.7)),
                                height: Math.max(1, Math.round(normalizedMetadata.height * 1.7)),
                                fit: "fill",
                                kernel: sharp.kernel.lanczos3,
                            })
                            .grayscale()
                            .normalize()
                            .sharpen()
                            .png()
                            .toFile(enhancedPng);

                        const auditedPages: TranslationLayoutPage[] = [];
                        const auditInputs = [normalizedPng, enlargedPng, enhancedPng];
                        for (const [auditIndex, localPath] of auditInputs.entries()) {
                            await this.throwIfCancelled(docId, parseMode);
                            const auditInputId = `${inputId}-audit-${auditIndex + 1}`;
                            requestCount += 1;
                            try {
                                const extracted = await extractLayoutWithDocumentOcrBatch([{
                                    id: auditInputId,
                                    localPath,
                                    filename: path.basename(localPath),
                                }], layoutPrompt, {
                                    cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                                });
                                const auditedPage = extracted?.[auditInputId];
                                if (auditedPage) auditedPages.push(auditedPage);
                            } catch (auditError: any) {
                                if (
                                    auditError instanceof DocumentProcessingCancelledError
                                    || auditError?.message?.includes("cancelled")
                                ) {
                                    throw auditError;
                                }
                                console.warn(
                                    `[DocumentLayout] figure_coordinate_audit_failed docId=${docId} `
                                    + `page=${candidate.pageIndex + 1} audit=${auditIndex + 1} `
                                    + `error=${String(auditError?.message || auditError).slice(0, 500)}`,
                                );
                            }
                        }
                        if (auditedPages.length === 0) {
                            throw new Error("Figure coordinate audits returned no page");
                        }
                        const merged = mergeCroppedFigureLayoutAudits(
                            candidate.page,
                            auditedPages,
                            candidate.refinementCropBox,
                            candidate.normalizationRotation,
                        );
                        if (merged === candidate.page) {
                            throw new Error("Cropped figure OCR did not match any source labels");
                        }
                        refinedPages[candidate.pageIndex] = merged;
                        console.log(
                            `[DocumentLayout] figure_coordinates_refined docId=${docId} `
                            + `page=${candidate.pageIndex + 1} rotation=${candidate.normalizationRotation} `
                            + `crop=${candidate.refinementCropBox.join(",")} `
                            + `audits=${auditedPages.length} `
                            + `labels=${auditedPages.map(page => page.blocks.filter(block => block.kind === "figure_text").length).join(",")}`,
                        );
                    } catch (error: any) {
                        if (error instanceof DocumentProcessingCancelledError || error?.message?.includes("cancelled")) {
                            throw error;
                        }
                        console.warn(
                            `[DocumentLayout] figure_coordinate_refinement_failed docId=${docId} `
                            + `page=${candidate.pageIndex + 1} error=${String(error?.message || error).slice(0, 500)}`,
                        );
                    } finally {
                        inputDurationMs[inputId] = Date.now() - startedAt;
                    }
                }
            },
        );
        await Promise.all(workers);
        return { pages: refinedPages, requestCount, inputDurationMs };
    }

    private async extractScannedPdfInBatches(
        docId: string,
        filename: string,
        pagePdfs: string[],
        parseMode: ParseMode,
        startedAt: number,
    ): Promise<{ text: string; layout?: TranslationLayoutDocument } | null> {
        const resolvedPrompt = await this.getDocumentOcrPrompt();
        // During a rolling deploy an older orchestrator can briefly lack the
        // centralized prompt endpoint. Keep the established per-page path usable.
        if (!resolvedPrompt) return null;
        const layoutPrompt = await this.getDocumentLayoutOcrPrompt();
        const useStructuredLayout = Boolean(layoutPrompt && getDocumentOcrProvider() === "gemini");

        const pageTexts: string[] = new Array(pagePdfs.length);
        const layoutPages: Array<TranslationLayoutPage | undefined> = new Array(pagePdfs.length);
        const completedInputIds: string[] = [];
        const textDetectedInputIds: string[] = [];
        const failures: OfficeGraphicOcrFailure[] = [];
        const recoveryPageIndexes = new Set<number>();
        const inputDurationMs: Record<string, number> = {};
        const batches: number[][] = [];
        const activeBatchSize = useStructuredLayout ? EXACT_LAYOUT_OCR_BATCH_SIZE : EXACT_PDF_OCR_BATCH_SIZE;
        for (let index = 0; index < pagePdfs.length; index += activeBatchSize) {
            batches.push(
                Array.from(
                    { length: Math.min(activeBatchSize, pagePdfs.length - index) },
                    (_, offset) => index + offset,
                ),
            );
        }

        const pageSizes = await Promise.all(pagePdfs.map(async pagePdf => (await fs.stat(pagePdf)).size));
        let nextBatchIndex = 0;
        let completedPageCount = 0;
        let ocrRequestCount = 0;
        let layoutOcrRequestCount = 0;
        const batchConcurrency = Math.max(
            1,
            Math.min(
                batches.length,
                useStructuredLayout
                    ? EXACT_LAYOUT_OCR_CONCURRENCY
                    : Math.ceil(EXACT_PAGED_OCR_CONCURRENCY / activeBatchSize),
            ),
        );
        await this.setProcessingProgress(
            docId,
            "text_extracting",
            `检测到扫描型 PDF，正在批量 OCR 0/${pagePdfs.length} 页`,
            18,
            0,
            pagePdfs.length,
        );

        const workers = Array.from({ length: batchConcurrency }, async () => {
            while (true) {
                await this.throwIfCancelled(docId, parseMode);
                const batchIndex = nextBatchIndex;
                nextBatchIndex += 1;
                if (batchIndex >= batches.length) return;
                const pageIndexes = batches[batchIndex]!;
                const batchStartedAt = Date.now();
                const inputs = pageIndexes.map(pageIndex => ({
                    id: `page-${pageIndex + 1}`,
                    localPath: pagePdfs[pageIndex]!,
                    filename: path.basename(pagePdfs[pageIndex]!),
                }));
                try {
                    const results = await retryWithBackoff(async (): Promise<Record<string, string>> => {
                        ocrRequestCount += 1;
                        if (useStructuredLayout && layoutPrompt) {
                            layoutOcrRequestCount += 1;
                            const structured = await extractLayoutWithDocumentOcrBatch(inputs, layoutPrompt, {
                                cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                            });
                            if (!structured) throw new Error("Structured layout OCR returned no pages");
                            return Object.fromEntries(Object.entries(structured).map(([id, page]) => {
                                const pageIndex = Number(id.slice(id.lastIndexOf("-") + 1)) - 1;
                                if (pageIndex >= 0 && pageIndex < layoutPages.length) layoutPages[pageIndex] = page;
                                return [id, layoutPageToText(page)];
                            }));
                        }
                        return extractTextWithDocumentOcrBatch(inputs, resolvedPrompt, {
                            cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                        });
                    }, useStructuredLayout ? EXACT_LAYOUT_OCR_RETRIES : 2, 1500);
                    for (const pageIndex of pageIndexes) {
                        const inputId = `page-${pageIndex + 1}`;
                        const text = String(results[inputId] || "").trim();
                        if (!hasMeaningfulExtractedText(text)) {
                            recoveryPageIndexes.add(pageIndex);
                            continue;
                        }
                        pageTexts[pageIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageIndex + 1}§§>\n${text}`;
                        completedInputIds.push(inputId);
                        textDetectedInputIds.push(inputId);
                    }
                } catch (error: any) {
                    for (const pageIndex of pageIndexes) {
                        recoveryPageIndexes.add(pageIndex);
                    }
                } finally {
                    const batchDurationMs = Date.now() - batchStartedAt;
                    for (const pageIndex of pageIndexes) {
                        inputDurationMs[`page-${pageIndex + 1}`] = batchDurationMs;
                    }
                    completedPageCount += pageIndexes.length;
                    await this.setProcessingProgress(
                        docId,
                        "text_extracting",
                        `正在批量 OCR ${completedPageCount}/${pagePdfs.length} 页`,
                        18 + (completedPageCount / pagePdfs.length) * 37,
                        completedPageCount,
                        pagePdfs.length,
                    ).catch(() => undefined);
                    console.log(
                        `[DocumentPDF] batch_complete docId=${docId} batch=${batchIndex + 1}/${batches.length} `
                        + `pages=${pageIndexes.map(index => index + 1).join(",")} elapsedMs=${batchDurationMs}`,
                    );
                }
            }
        });
        await Promise.all(workers);

        const recoveryIndexes = [...recoveryPageIndexes].sort((a, b) => a - b);
        if (recoveryIndexes.length > 0 && !useStructuredLayout) {
            console.warn(
                `[DocumentPDF] batch_recovery_start docId=${docId} `
                + `pages=${recoveryIndexes.map(index => index + 1).join(",")}`,
            );
            let nextRecoveryIndex = 0;
            const recoveryWorkers = Array.from(
                { length: Math.min(2, recoveryIndexes.length) },
                async () => {
                    while (true) {
                        await this.throwIfCancelled(docId, parseMode);
                        const queueIndex = nextRecoveryIndex;
                        nextRecoveryIndex += 1;
                        if (queueIndex >= recoveryIndexes.length) return;
                        const pageIndex = recoveryIndexes[queueIndex]!;
                        const inputId = `page-${pageIndex + 1}`;
                        const recoveryStartedAt = Date.now();
                        try {
                            const text = await retryWithBackoff(async () => {
                                ocrRequestCount += 1;
                                return this.extractTextWithOcrFallback(
                                    pagePdfs[pageIndex]!,
                                    path.basename(pagePdfs[pageIndex]!),
                                    resolvedPrompt,
                                    {
                                        cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                                        includePageMarkers: false,
                                    },
                                );
                            }, 2, 1500);
                            const normalized = text.trim();
                            if (!hasMeaningfulExtractedText(normalized)) {
                                throw new Error("Single-page recovery OCR returned empty text");
                            }
                            pageTexts[pageIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageIndex + 1}§§>\n${normalized}`;
                            completedInputIds.push(inputId);
                            textDetectedInputIds.push(inputId);
                        } catch (error: any) {
                            failures.push({
                                objectId: inputId,
                                reason: String(error?.message || error).slice(0, 1_000),
                            });
                            pageTexts[pageIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageIndex + 1}§§>\n${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                        } finally {
                            inputDurationMs[inputId] = (inputDurationMs[inputId] || 0) + (Date.now() - recoveryStartedAt);
                            await this.setProcessingProgress(
                                docId,
                                "text_extracting",
                                `正在补充 OCR ${queueIndex + 1}/${recoveryIndexes.length} 页`,
                                55,
                                queueIndex + 1,
                                recoveryIndexes.length,
                            ).catch(() => undefined);
                        }
                    }
                },
            );
            await Promise.all(recoveryWorkers);
        } else if (recoveryIndexes.length > 0) {
            console.warn(
                `[DocumentPDF] layout_recovery_delegated docId=${docId} `
                + `pages=${recoveryIndexes.map(index => index + 1).join(",")}`,
            );
        }

        const layoutResult = await this.extractStructuredPdfLayout(
            docId,
            filename,
            pagePdfs,
            parseMode,
            layoutPages,
            layoutPrompt,
        );
        if (layoutResult.layout && layoutPrompt) {
            const refinement = await this.refineFigureLayoutPages(
                docId,
                pagePdfs,
                layoutResult.layout.pages,
                layoutPrompt,
                parseMode,
            );
            layoutResult.layout.pages = refinement.pages;
            layoutResult.requestCount += refinement.requestCount;
            for (const [inputId, durationMs] of Object.entries(refinement.inputDurationMs)) {
                layoutResult.inputDurationMs[inputId] = (
                    layoutResult.inputDurationMs[inputId] || 0
                ) + durationMs;
            }
        }
        for (const layoutFailure of layoutResult.failures) {
            if (!failures.some(failure => failure.objectId === layoutFailure.objectId)) {
                failures.push(layoutFailure);
            }
        }
        if (layoutResult.layout) {
            for (const [pageIndex, page] of layoutResult.layout.pages.entries()) {
                const inputId = `page-${pageIndex + 1}`;
                if (!pageTexts[pageIndex]) {
                    const text = layoutPageToText(page).trim();
                    pageTexts[pageIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageIndex + 1}§§>\n${text}`;
                    if (!completedInputIds.includes(inputId)) completedInputIds.push(inputId);
                    if (hasMeaningfulExtractedText(text) && !textDetectedInputIds.includes(inputId)) {
                        textDetectedInputIds.push(inputId);
                    }
                }
            }
        }
        const joinedText = pageTexts.join("\n\n");
        const extractionAudit: TranslationSourceExtractionAudit = {
            version: 1,
            docId,
            filename,
            parseMode: "exact",
            strategy: "pdf_scanned_batch_ocr",
            status: failures.length > 0 ? "failed" : "passed",
            inputObjectCount: pagePdfs.length,
            eligibleInputCount: pagePdfs.length,
            ocrRequestCount,
            ocrInputBytes: pageSizes.reduce((sum, size) => sum + size, 0),
            nativeTextInputIds: [],
            ocrInputIds: pagePdfs.map((_, index) => `page-${index + 1}`),
            layoutOcrRequestCount: layoutOcrRequestCount + layoutResult.requestCount,
            layoutInputIds: layoutResult.completedInputIds,
            layoutInputDurationMs: layoutResult.inputDurationMs,
            inputDurationMs,
            elapsedMs: Date.now() - startedAt,
            completedInputIds: [...completedInputIds].sort(),
            textDetectedInputIds: [...textDetectedInputIds].sort(),
            skippedByPolicyInputIds: [],
            failedInputIds: failures.map(failure => failure.objectId).sort(),
            failures: failures.map(failure => ({ inputId: failure.objectId, reason: failure.reason })),
            circuitBreakerOpened: false,
            retryable: true,
            sourceCharacterCount: joinedText.length,
            checkedAt: new Date().toISOString(),
        };
        await this.setExactExtractionAudit(docId, extractionAudit).catch((auditError: any) => {
            console.warn(`[DocumentService] Failed to persist scanned PDF audit for ${docId}: ${auditError?.message || auditError}`);
        });
        if (failures.length > 0) throw new PagedOcrIncompleteError(extractionAudit);
        if (!hasMeaningfulExtractedText(joinedText)) throw new Error("Scanned PDF batch OCR returned no meaningful text");
        return {
            text: joinedText,
            ...(layoutResult.layout ? { layout: layoutResult.layout } : {}),
        };
    }

    private async extractPdfByPagedOcr(
        docId: string,
        pdfPath: string,
        parseMode: ParseMode,
        filename = path.basename(pdfPath),
        layoutStoragePath = pdfPath,
    ): Promise<string> {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-pdf-pages-${docId}-`));
        try {
            const pagePrefix = path.join(tempDir, "page");
            const pagePdfs = await this.splitPdfToPagePdfs(pdfPath, pagePrefix);
            const startedAt = Date.now();
            const nativePreflightTexts = await Promise.all(pagePdfs.map(async (pagePdf, index) => {
                try {
                    const nativeText = await this.runCommandOutput(
                        "pdftotext",
                        ["-layout", pagePdf, "-"],
                        `PDF native text preflight page ${index + 1}`,
                    );
                    const quality = assessCatalogSourceQuality(nativeText);
                    return quality.publishable && quality.visibleCharacterCount >= 80 ? nativeText : "";
                } catch (nativeError: any) {
                    console.warn(
                        `[DocumentService] Native PDF preflight unavailable docId=${docId} `
                        + `page=${index + 1}: ${nativeError?.message || nativeError}`,
                    );
                    return "";
                }
            }));
            const scanOnlyPageCount = nativePreflightTexts.filter(text => !text).length;
            const scanOnlyRatio = scanOnlyPageCount / Math.max(1, pagePdfs.length);
            console.log(
                `[DocumentPDF] preflight docId=${docId} pages=${pagePdfs.length} `
                + `nativePages=${pagePdfs.length - scanOnlyPageCount} scanOnlyPages=${scanOnlyPageCount} `
                + `scanOnlyRatio=${scanOnlyRatio.toFixed(3)}`,
            );
            if (shouldUseScannedPdfBatch(pagePdfs.length - scanOnlyPageCount, pagePdfs.length)) {
                const batchedResult = await this.extractScannedPdfInBatches(
                    docId,
                    filename,
                    pagePdfs,
                    parseMode,
                    startedAt,
                );
                if (batchedResult) {
                    if (batchedResult.layout) {
                        await this.writeLayoutCache(layoutStoragePath, batchedResult.layout);
                    }
                    return batchedResult.text;
                }
            }

            const pageTexts: string[] = new Array(pagePdfs.length);
            const failures: OfficeGraphicOcrFailure[] = [];
            const completedInputIds: string[] = [];
            const textDetectedInputIds: string[] = [];
            const nativeTextInputIds: string[] = [];
            const ocrInputIds: string[] = [];
            const inputDurationMs: Record<string, number> = {};
            const settledInputIds = new Set<string>();
            let nextIndex = 0;
            let completedPageCount = 0;
            let lastReportedPageCount = 0;
            let circuitBreakerReason = "";
            let circuitBreakerPrimaryStatus: number | undefined;
            let circuitBreakerFallbackStatus: number | undefined;
            const workerCount = Math.max(1, Math.min(EXACT_PAGED_OCR_CONCURRENCY, pagePdfs.length));
            const workers = Array.from({ length: workerCount }, async () => {
                while (true) {
                    await this.throwIfCancelled(docId, parseMode);
                    if (circuitBreakerReason) return;
                    const currentIndex = nextIndex;
                    nextIndex += 1;
                    if (currentIndex >= pagePdfs.length) {
                        return;
                    }

                    const pageNo = currentIndex + 1;
                    const inputId = `page-${pageNo}`;
                    const pagePdf = pagePdfs[currentIndex]!;
                    const pageStartedAt = Date.now();
                    try {
                        let pageText = nativePreflightTexts[currentIndex] || "";
                        if (pageText) nativeTextInputIds.push(inputId);
                        if (!pageText) {
                            ocrInputIds.push(inputId);
                            pageText = await retryWithBackoff(async () => {
                                return await this.extractTextWithOcrFallback(pagePdf, path.basename(pagePdf), undefined, {
                                    cancellationCheck: async () => this.isCancellationRequested(docId, parseMode),
                                    includePageMarkers: false,
                                });
                            }, 2, 1500);
                        }
                        const normalized = pageText.trim();
                        pageTexts[currentIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageNo}§§>\n${normalized}`;
                        completedInputIds.push(inputId);
                        settledInputIds.add(inputId);
                        if (normalized) textDetectedInputIds.push(inputId);
                    } catch (err: any) {
                        failures.push({ objectId: inputId, reason: String(err?.message || err).slice(0, 1_000) });
                        settledInputIds.add(inputId);
                        pageTexts[currentIndex] = `${PAGE_SEPARATOR_PREFIX}:${pageNo}§§>\n${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                        console.warn(
                            `[DocumentService] Exact paged OCR failed at page ${pageNo} for doc ${docId}: ${err?.message || err}`
                        );
                        if (err?.retryable === false && !circuitBreakerReason) {
                            circuitBreakerReason = `non-retryable provider chain failure from ${inputId}`;
                            circuitBreakerPrimaryStatus = Number.isFinite(err?.primaryStatus) ? Number(err.primaryStatus) : undefined;
                            circuitBreakerFallbackStatus = Number.isFinite(err?.fallbackStatus) ? Number(err.fallbackStatus) : undefined;
                            console.error(
                                `[DocumentOCR] paged_circuit_breaker_open docId=${docId} trigger=${inputId} `
                                + `primaryStatus=${circuitBreakerPrimaryStatus ?? "unknown"} `
                                + `fallbackStatus=${circuitBreakerFallbackStatus ?? "unknown"}`
                            );
                        }
                    } finally {
                        inputDurationMs[inputId] = Date.now() - pageStartedAt;
                        completedPageCount += 1;
                        const reportEvery = Math.max(1, Math.ceil(pagePdfs.length / 20));
                        if (
                            completedPageCount === pagePdfs.length
                            || completedPageCount - lastReportedPageCount >= reportEvery
                        ) {
                            lastReportedPageCount = completedPageCount;
                            await this.setProcessingProgress(
                                docId,
                                "text_extracting",
                                `正在精确解析 ${completedPageCount}/${pagePdfs.length} 页`,
                                18 + (completedPageCount / pagePdfs.length) * 37,
                                completedPageCount,
                                pagePdfs.length,
                            ).catch(() => undefined);
                        }
                        console.log(
                            `[DocumentPDF] page_complete docId=${docId} page=${pageNo}/${pagePdfs.length} `
                            + `strategy=${nativeTextInputIds.includes(inputId) ? "native" : "ocr"} `
                            + `elapsedMs=${inputDurationMs[inputId]}`,
                        );
                    }
                }
            });

            await Promise.all(workers);

            if (circuitBreakerReason) {
                for (let index = 0; index < pagePdfs.length; index += 1) {
                    const pageNo = index + 1;
                    const inputId = `page-${pageNo}`;
                    if (settledInputIds.has(inputId)) continue;
                    failures.push({ objectId: inputId, reason: `not attempted: ${circuitBreakerReason}` });
                    pageTexts[index] = `${PAGE_SEPARATOR_PREFIX}:${pageNo}§§>\n${EXACT_PAGE_FAILED_PLACEHOLDER}`;
                    settledInputIds.add(inputId);
                }
            }

            console.log(
                `[DocumentService] Exact hybrid PDF extraction finished docId=${docId} provider=${getDocumentOcrProvider()} `
                + `totalPages=${pagePdfs.length} completedPages=${completedInputIds.length} failedPages=${failures.length} `
                + `nativePages=${nativeTextInputIds.length} ocrPages=${ocrInputIds.length} `
                + `failedInputIds=${failures.map(failure => failure.objectId).join(",") || "none"} `
                + `circuitBreaker=${circuitBreakerReason ? "open" : "closed"} elapsedMs=${Date.now() - startedAt}`
            );

            let joinedText = pageTexts.join("\n\n");
            
            // 1. Glue hyphenated words split across page breaks (e.g. infor-<§§FM_PAGE:75§§>\nmation -> information<§§FM_PAGE:75§§>\n)
            joinedText = joinedText.replace(
                /([a-zA-Z]+)-\s*<§§FM_PAGE:(\d+)§§>\s*([a-zA-Z]+)/gi,
                "$1$3\n\n<§§FM_PAGE:$2§§>\n"
            );

            // 1.5. Glue words split across page breaks without hyphens (e.g. tex<§§FM_PAGE:75§§>t -> text\n\n<§§FM_PAGE:75§§>\n)
            joinedText = joinedText.replace(
                /([a-zA-Z]+)\s*<§§FM_PAGE:(\d+)§§>\s*([a-zA-Z]+)/g,
                "$1$3\n\n<§§FM_PAGE:$2§§>\n"
            );

            // 2. Glue code block fences split across page breaks (e.g. ```mermai<§§FM_PAGE:75§§>\nd -> ```mermaid<§§FM_PAGE:75§§>\n)
            joinedText = joinedText.replace(
                /(\x60{3,}|~{3,})([a-zA-Z]+)\s*<§§FM_PAGE:(\d+)§§>\s*([a-zA-Z]+)/g,
                "$1$2$4\n\n<§§FM_PAGE:$3§§>\n"
            );

            const layoutResult = await this.extractStructuredPdfLayout(
                docId,
                filename,
                pagePdfs,
                parseMode,
            );
            for (const layoutFailure of layoutResult.failures) {
                if (!failures.some(failure => failure.objectId === layoutFailure.objectId)) {
                    failures.push(layoutFailure);
                }
            }
            if (layoutResult.layout) {
                await this.writeLayoutCache(layoutStoragePath, layoutResult.layout);
            }

            const extractionAudit: TranslationSourceExtractionAudit = {
                version: 1,
                docId,
                filename,
                parseMode: "exact",
                strategy: "pdf_hybrid_native_ocr",
                status: failures.length > 0 ? "failed" : "passed",
                inputObjectCount: pagePdfs.length,
                eligibleInputCount: pagePdfs.length,
                ocrRequestCount: ocrInputIds.length,
                nativeTextInputIds: [...nativeTextInputIds].sort(),
                ocrInputIds: [...ocrInputIds].sort(),
                layoutOcrRequestCount: layoutResult.requestCount,
                layoutInputIds: layoutResult.completedInputIds,
                layoutInputDurationMs: layoutResult.inputDurationMs,
                inputDurationMs,
                elapsedMs: Date.now() - startedAt,
                completedInputIds: [...completedInputIds].sort(),
                textDetectedInputIds: [...textDetectedInputIds].sort(),
                skippedByPolicyInputIds: [],
                failedInputIds: failures.map(failure => failure.objectId).sort(),
                failures: failures.map(failure => ({ inputId: failure.objectId, reason: failure.reason })),
                circuitBreakerOpened: Boolean(circuitBreakerReason),
                ...(circuitBreakerPrimaryStatus != null ? { primaryStatus: circuitBreakerPrimaryStatus } : {}),
                ...(circuitBreakerFallbackStatus != null ? { fallbackStatus: circuitBreakerFallbackStatus } : {}),
                retryable: !circuitBreakerReason,
                sourceCharacterCount: joinedText.length,
                checkedAt: new Date().toISOString(),
            };
            await this.setExactExtractionAudit(docId, extractionAudit).catch((auditError: any) => {
                console.warn(`[DocumentService] Failed to persist exact extraction audit for ${docId}: ${auditError?.message || auditError}`);
            });

            if (failures.length > 0) {
                throw new PagedOcrIncompleteError(extractionAudit);
            }
            if (!hasMeaningfulExtractedText(joinedText)) {
                throw new Error(`Exact paged OCR returned no meaningful text for ${pagePdfs.length} pages`);
            }

            return joinedText;
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    }

    private async parseXmlNatively(filePath: string, filename: string): Promise<string> {
        console.log(`[DocumentService] Parsing XML ${filename} natively...`);
        const buf = await fs.readFile(filePath, "utf-8");
        const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
        try {
            const parsed = parser.parse(buf);
            let text = JSON.stringify(parsed);
            let claims = "";
            let desc = "";
            if (parsed["patent-data"]) {
                claims = JSON.stringify(parsed["patent-data"].claims || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.claims || "");
                desc = JSON.stringify(parsed["patent-data"].description || "") + JSON.stringify(parsed["patent-data"]["ep-patent-document"]?.description || "");
            }
            if (claims.length > 50 || desc.length > 50) {
                text = `CLAIMS:\n${claims}\n\nDESCRIPTION:\n${desc}`;
            }
            return text;
        } catch {
            return buf;
        }
    }

    private async extractTextByStrategy(
        strategy: ParseStrategy,
        options: { docId: string; filePath: string; filename: string; parseMode: ParseMode }
    ): Promise<string> {
        const { docId, filePath, filename, parseMode } = options;

        if (strategy === "read_text") {
            return fs.readFile(filePath, "utf-8");
        }

        if (strategy === "docx_mammoth") {
            return this.extractDocxRawText(filePath, filename);
        }

        if (strategy === "doc_mammoth_or_ocr") {
            console.log(`[DocumentService] Extracting ${filename} (.doc) with mammoth fallback...`);
            try {
                const buf = await fs.readFile(filePath);
                const result = await mammoth.extractRawText({ buffer: buf });
                return result.value;
            } catch {
                console.log(`[DocumentService] mammoth failed for .doc, converting to PDF via LibreOffice...`);
                const docTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-doc-convert-${docId}-`));
                try {
                    const convertedPdf = await this.convertOfficeToPdf(filePath, docTempDir);
                    const text = await this.extractTextWithOcrFallback(convertedPdf, filename.replace(/\.doc$/i, '.pdf'), undefined, {
                        cancellationCheck: async () => this.isCancellationRequested(docId, parseMode)
                    });
                    return text;
                } finally {
                    await fs.rm(docTempDir, { recursive: true, force: true });
                }
            }
        }

        if (strategy === "pdf_ocr" || strategy === "image_ocr" || strategy === "binary_ocr") {
            console.log(`[DocumentService] Sending ${filename} to ${getDocumentOcrProvider()} API for OCR...`);
            return this.extractTextWithOcrFallback(filePath, filename, undefined, {
                cancellationCheck: async () => this.isCancellationRequested(docId, parseMode)
            });
        }

        if (strategy === "xml_native") {
            return this.parseXmlNatively(filePath, filename);
        }

        if (strategy === "pdf_paged_ocr") {
            console.log(`[DocumentService] Running exact paged OCR for PDF ${filename} (split to page PDFs)...`);
            return this.extractPdfByPagedOcr(docId, filePath, parseMode, filename);
        }

        if (strategy === "office_native_with_graphics_ocr") {
            console.log(`[DocumentService] Running exact pipeline for ${filename}: native body + embedded graphic OCR...`);
            try {
                return await this.extractOfficeNativeText(docId, filePath, filename, parseMode);
            } catch (nativeError: any) {
                if (nativeError instanceof DocumentProcessingCancelledError || nativeError?.message?.includes("cancelled")) {
                    throw nativeError;
                }
                if (nativeError instanceof OfficeGraphicOcrIncompleteError) {
                    console.error(
                        `[DocumentService] Office exact extraction blocked for ${filename}: code=${nativeError.code} ${nativeError.message}`
                    );
                    throw nativeError;
                }
                console.warn(
                    `[DocumentService] Office native extraction failed for ${filename}; falling back to paged OCR: ${nativeError?.message || nativeError}`
                );
            }

            const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-office-${docId}-`));
            try {
                const pdfPath = await this.convertOfficeToPdf(filePath, tempDir);
                const ocrText = await this.extractPdfByPagedOcr(docId, pdfPath, parseMode, filename, filePath);
                if (path.extname(filename).toLowerCase() === ".docx" && this.isLikelyTofuCorruption(ocrText)) {
                    console.warn(`[DocumentService] OCR output for ${filename} appears corrupted (tofu blocks). Falling back to mammoth text.`);
                    const fallbackText = await this.extractDocxRawText(filePath, filename);
                    if (fallbackText.trim()) return fallbackText;
                }
                return ocrText;
            } finally {
                await fs.rm(tempDir, { recursive: true, force: true });
            }
        }

        throw new Error(`Unsupported file type for parsing strategy: ${strategy}`);
    }

    private async extractDocxRawText(filePath: string, filename: string): Promise<string> {
        console.log(`[DocumentService] Extracting ${filename} with mammoth...`);
        const buf = await fs.readFile(filePath);
        const result = await mammoth.extractRawText({ buffer: buf });
        return result.value || "";
    }

    private buildCatalogSample(text: string): string {
        const pageParts = text.split(PAGE_SEPARATOR_PREFIX);
        if (pageParts.length > 1) {
            const pages = pageParts.slice(1).map(part => `${PAGE_SEPARATOR_PREFIX}${part}`);
            const selected = [...pages.slice(0, 3), ...(pages.length > 3 ? [pages[pages.length - 1]!] : [])];
            return selected.join("\n\n").slice(0, CATALOG_HEAD_CHARS + CATALOG_TAIL_CHARS);
        }
        if (text.length <= CATALOG_HEAD_CHARS + CATALOG_TAIL_CHARS) return text;
        return `${text.slice(0, CATALOG_HEAD_CHARS)}\n\n[...中间内容在目录级抽取中省略...]\n\n${text.slice(-CATALOG_TAIL_CHARS)}`;
    }

    private async extractCatalogSource(docId: string, filePath: string, filename: string): Promise<string> {
        const defaultText = await this.readCachedText(this.getTextCachePath(filePath, "default"));
        if (defaultText) {
            await this.persistArchivedText(docId, "default", defaultText);
            return this.buildCatalogSample(defaultText);
        }
        const exactText = await this.readCachedText(this.getTextCachePath(filePath, "exact"));
        if (exactText) {
            await this.persistArchivedText(docId, "exact", exactText);
            return this.buildCatalogSample(exactText);
        }

        const ext = path.extname(filename).toLowerCase();
        if (ext === ".txt" || ext === ".md" || ext === ".csv") {
            return this.buildCatalogSample(await fs.readFile(filePath, "utf-8"));
        }
        if (ext === ".xml") {
            return this.buildCatalogSample(await this.parseXmlNatively(filePath, filename));
        }
        if (ext === ".docx") {
            return this.buildCatalogSample(await this.extractDocxRawText(filePath, filename));
        }
        if (ext === ".pdf") {
            return this.buildCatalogSample(await this.extractPdfCatalogText(filePath, filename));
        }
        if ([".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tif", ".tiff"].includes(ext)) {
            return this.buildCatalogSample(await this.extractTextWithOcrFallback(filePath, filename));
        }
        if ([".doc", ".ppt", ".pptx", ".xls", ".xlsx", ".rtf"].includes(ext)) {
            const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `flowmind-catalog-office-${docId}-`));
            try {
                const pdfPath = await this.convertOfficeToPdf(filePath, tempDir);
                return this.buildCatalogSample(await this.extractPdfCatalogText(pdfPath, filename));
            } finally {
                await fs.rm(tempDir, { recursive: true, force: true });
            }
        }
        return this.buildCatalogSample(await this.extractTextWithOcrFallback(filePath, filename));
    }

    async processDocumentCatalog(
        docId: string,
        caseId: string,
        filePath: string,
        filename: string,
        force = false
    ): Promise<void> {
        const existing = await this.store.documents.findOne({ id: docId });
        if (!existing) throw new NotFoundException("Document not found");
        if (!force && existing.catalogStatus === "completed" && existing.extractedMeta) return;

        await this.setCatalogStatus(docId, "processing");
        await this.setProcessingProgress(docId, "catalog_extracting", "正在提取轻量目录", 25);
        try {
            const text = await this.extractCatalogSource(docId, filePath, filename);
            if (!hasMeaningfulExtractedText(text)) throw new Error("Catalog text extraction is empty");
            await this.persistArchivedText(docId, "catalog", text);
            const sourceQuality = assessCatalogSourceQuality(text);
            if (!sourceQuality.publishable) {
                console.warn(
                    `[DocumentService] Catalog preview deferred docId=${docId} filename=${filename} `
                    + `reason=${sourceQuality.reason} visibleChars=${sourceQuality.visibleCharacterCount} `
                    + `longestToken=${sourceQuality.longestTokenLength}`
                );
                await this.setProcessingProgress(
                    docId,
                    "catalog_extracting",
                    "轻量预览未获得可靠正文，等待全文解析",
                    45,
                );
                await this.queueDocumentProcessing(docId, "default", { indexForRag: false });
                return;
            }
            await this.extractAndPersistDocumentIntelligence(docId, caseId, filename, text, "catalog");
        } catch (err: any) {
            await this.setCatalogFailed(docId, err?.message || "Document catalog extraction failed");
            throw err;
        }
    }

    private isLikelyTofuCorruption(text: string): boolean {
        const sample = (text || "").slice(0, 200_000);
        const visibleChars = sample.replace(/\s+/g, "");
        if (visibleChars.length < 80) return false;

        const tofuChars = (sample.match(TOFU_CHAR_PATTERN) || []).join("").length;
        const replacementChars = (sample.match(/\uFFFD/g) || []).length;
        const suspiciousChars = tofuChars + replacementChars;
        const suspiciousRatio = suspiciousChars / Math.max(visibleChars.length, 1);
        const hasLongTofuRun = /[■□█▓▒]{20,}/.test(sample);

        return hasLongTofuRun || suspiciousRatio >= 0.08;
    }

    async processDocumentInternal(
        docId: string,
        caseId: string,
        filePath: string,
        filename: string,
        docType: string,
        parseMode: ParseMode = "default",
        options?: { indexForRag?: boolean }
    ) {
        await this.setModeStatus(docId, parseMode, "processing");
        await this.clearModeError(docId, parseMode);
        await this.setProcessingProgress(docId, "text_extracting", "正在解析全文", 18);

        const cachePath = this.getTextCachePath(filePath, parseMode);
        let text = "";
        let shouldRefreshTextCache = false;

        try {
            await this.throwIfCancelled(docId, parseMode);
            const cachedText = await this.readCachedText(cachePath);
            if (cachedText && hasMeaningfulExtractedText(cachedText)) {
                text = cachedText;
                console.log(`[DocumentService] Using cached ${parseMode} text for ${filename}`);
            } else {
                if (cachedText) {
                    console.warn(`[DocumentService] Ignoring invalid ${parseMode} text cache for ${filename}`);
                }
                shouldRefreshTextCache = true;
                const strategy = ParserRouter.resolve(path.extname(filename), parseMode);
                text = await this.extractTextByStrategy(strategy, { docId, filePath, filename, parseMode });
            }

            if (!text || !hasMeaningfulExtractedText(text)) {
                throw new Error("Extracted text is empty");
            }

            await this.throwIfCancelled(docId, parseMode);
            const persistedBeforeWrite = await this.readCachedText(cachePath);
            if (shouldRefreshTextCache || !hasMeaningfulExtractedText(persistedBeforeWrite)) {
                await fs.writeFile(cachePath, text, "utf-8");
            }

            const persisted = await this.readCachedText(cachePath);
            if (!persisted) {
                throw new Error("Failed to persist non-empty text cache");
            }
            text = persisted;
            await this.persistArchivedText(docId, parseMode, text);
            await this.setProcessingProgress(docId, "text_extracting", "全文已提取，正在整理", 55);
        } catch (err: any) {
            const reason = err?.message || "Document text extraction failed";
            await this.setModeFailed(docId, parseMode, reason);
            throw err;
        }

        await this.throwIfCancelled(docId, parseMode);
        const catalogPromise = this.extractAndPersistDocumentIntelligence(
            docId,
            caseId,
            filename,
            text,
            "full"
        ).catch(async (err: any) => {
            console.error(`[DocumentService] Catalog extraction failed for ${filename}:`, err?.message || err);
            await this.setCatalogFailed(docId, err?.message || "Document catalog extraction failed");
        });

        if (parseMode === "exact") {
            await this.setModeStatus(docId, "exact", "completed");
            await this.clearModeError(docId, "exact");
            if (typeof (this.store.documents as any).updateMany === "function") {
                await this.store.documents.updateMany(
                    { storagePath: filePath },
                    {
                        $set: {
                            "parseVersionByMode.exact": EXACT_TEXT_STRUCTURE_VERSION,
                            "parseStatusByMode.exact": "completed",
                        },
                        $unset: { "parseErrorByMode.exact": "" },
                    },
                );
            }
            await catalogPromise;
            await this.setProcessingProgress(docId, "completed", "精确解析已完成", 100);
            return;
        }

        const latestDocument = await this.store.documents.findOne({ id: docId });
        const indexForRag = options?.indexForRag === true || Boolean(latestDocument?.deepRequestedAt);

        if (!indexForRag) {
            await this.setModeStatus(docId, "default", "completed");
            await this.clearModeError(docId, "default");
            await catalogPromise;
            await this.setProcessingProgress(docId, "completed", "全文解析已完成", 100);
            return;
        }

        const chunks: string[] = [];
        const CHUNK_SIZE = 500;
        const OVERLAP = 50;
        let index = 0;
        while (index < text.length) {
            chunks.push(text.slice(index, index + CHUNK_SIZE));
            index += CHUNK_SIZE - OVERLAP;
        }

        console.log(`[DocumentService] Parsed and chunked ${filename} into ${chunks.length} chunks.`);

        const LITELLM_PROXY_EMBED = process.env.LITELLM_PROXY_BASE_URL || "http://litellm:4000";
        const LITELLM_KEY_EMBED = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

        let indexingSucceeded = false;
        try {
            await this.throwIfCancelled(docId, "default");
            const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";
            await ensureQdrantCollection(QDRANT_URL, CASES_COLLECTION);
            await deleteQdrantVectorsForDocument(QDRANT_URL, CASES_COLLECTION, docId);

            const embeddingStart = Date.now();
            let totalVecCount = 0;
            const BATCH_SIZE = 10;
            await this.setProcessingProgress(docId, "indexing", "正在建立全文索引", 60, 0, chunks.length);
            
            for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
                const chunkBatch = chunks.slice(i, i + BATCH_SIZE);
                
                const response = await fetch(`${LITELLM_PROXY_EMBED}/v1/embeddings`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${LITELLM_KEY_EMBED}`
                    },
                    body: JSON.stringify({
                        model: EMBEDDING_MODEL,
                        input: chunkBatch,
                        encoding_format: "float",
                        extra_body: { dimensions: EMBEDDING_DIMENSIONS },
                        drop_params: true
                    })
                });

                if (!response.ok) {
                    const err = await response.text();
                    throw new Error(`LiteLLM Embedding API error: ${err}`);
                }

                const embs = await response.json();
                const vecCount = embs.data?.length ?? 0;
                
                if (vecCount > 0 && embs.data) {
                    const firstDim = Array.isArray(embs.data[0]?.embedding) ? embs.data[0].embedding.length : 0;
                    if (firstDim !== EMBEDDING_DIMENSIONS) {
                        throw new Error(`Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${firstDim}`);
                    }
                    
                    const points = embs.data.map((embObj: any, idx: number) => ({
                        id: stableQdrantPointId(docId, i + idx),
                        vector: embObj.embedding,
                        payload: {
                            caseId,
                            docId,
                            filename,
                            parseMode: "default",
                            chunkIndex: i + idx,
                            text: chunkBatch[idx]
                        }
                    }));

                    const qdrantRes = await fetch(`${QDRANT_URL}/collections/${CASES_COLLECTION}/points?wait=true`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ points })
                    });

                    if (!qdrantRes.ok) {
                        throw new Error(`Failed to index vectors batch: ${await qdrantRes.text()}`);
                    }
                    totalVecCount += vecCount;
                    await this.setProcessingProgress(
                        docId,
                        "indexing",
                        "正在建立全文索引",
                        60 + (totalVecCount / Math.max(chunks.length, 1)) * 38,
                        totalVecCount,
                        chunks.length,
                    );
                }
            }
            if (totalVecCount !== chunks.length) {
                throw new Error(`Indexed vector count mismatch: expected ${chunks.length}, got ${totalVecCount}`);
            }
            await this.setRagStatus(docId, "indexed");
            indexingSucceeded = true;
            console.log(`[DocumentService] Successfully indexed ${totalVecCount} points to RAG ${CASES_COLLECTION} in ${Date.now() - embeddingStart}ms!`);
        } catch (e) {
            console.error(`[DocumentService] Embedding failed for ${filename}`, e);
            await this.setRagStatus(docId, "not_indexed");
        }

        void docType;
        await this.setModeStatus(docId, "default", "completed");
        await this.clearModeError(docId, "default");
        await catalogPromise;
        await this.setProcessingProgress(
            docId,
            indexingSucceeded ? "completed" : "failed",
            indexingSucceeded ? "全文与索引已完成" : "全文已完成，索引失败",
            100,
        );
    }

    private normalizeCatalogText(value: unknown, maxChars = 2_000): string {
        return typeof value === "string" ? value.trim().slice(0, maxChars) : "";
    }

    private normalizeExtractedCaseField(value: unknown): ExtractedCaseField | undefined {
        if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
        const item = value as Record<string, unknown>;
        const normalized: ExtractedCaseField = {
            value: this.normalizeCatalogText(item.value, 500),
            evidence: this.normalizeCatalogText(item.evidence, 1_000),
            verified: item.verified === true,
        };
        if (!normalized.value) return undefined;
        if (!normalized.evidence) normalized.verified = false;
        return normalized;
    }

    private normalizeWorkflowSignal(value: unknown): StoredDocumentExtractedMeta["workflowSignal"] {
        if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
        const item = value as Record<string, unknown>;
        const signal = this.normalizeCatalogText(item.value, 100);
        const allowed = new Set(["oa_pending", "translation_review", "authorization_complete", "none"]);
        if (!allowed.has(signal)) return undefined;
        const evidence = this.normalizeCatalogText(item.evidence, 1_000);
        return {
            value: signal as NonNullable<StoredDocumentExtractedMeta["workflowSignal"]>["value"],
            evidence,
            verified: item.verified === true && (signal === "none" || Boolean(evidence)),
        };
    }

    private normalizeExtractedMeta(
        data: unknown,
        sourceScope: "catalog" | "full"
    ): StoredDocumentExtractedMeta {
        const raw = data && typeof data === "object" && !Array.isArray(data)
            ? data as Record<string, any>
            : {};
        const rawCaseFields = raw.caseFields && typeof raw.caseFields === "object" && !Array.isArray(raw.caseFields)
            ? raw.caseFields as Record<string, unknown>
            : {};
        const fieldNames = [
            "caseNumber",
            "caseTitle",
            "applicant",
            "inventor",
            "patentAgency",
            "patentAgent",
            "filingDate",
            "oaIssueDate",
            "replyDeadline",
            "examiner",
            "examinationRound",
        ] as const;
        const caseFields: StoredDocumentExtractedMeta["caseFields"] = {};
        for (const name of fieldNames) {
            const field = this.normalizeExtractedCaseField(rawCaseFields[name]);
            if (field) caseFields[name] = field;
        }

        const keyContent = Array.isArray(raw.keyContent)
            ? raw.keyContent.map((item: unknown) => this.normalizeCatalogText(item, 1_000)).filter(Boolean).slice(0, 20)
            : [];
        const additionalFields = Array.isArray(raw.additionalFields)
            ? raw.additionalFields.map((item: any) => ({
                label: this.normalizeCatalogText(item?.label, 200),
                value: this.normalizeCatalogText(item?.value, 2_000),
            })).filter((item: { label: string; value: string }) => item.label && item.value).slice(0, 30)
            : [];
        const citedReferences = Array.isArray(raw.citedReferences)
            ? raw.citedReferences.map((item: any) => ({
                label: this.normalizeCatalogText(item?.label, 100),
                publicationNumber: this.normalizeCatalogText(item?.publicationNumber, 300),
                relatedClaims: Array.isArray(item?.relatedClaims)
                    ? item.relatedClaims.map((claim: unknown) => this.normalizeCatalogText(claim, 100)).filter(Boolean).slice(0, 50)
                    : [],
                notes: this.normalizeCatalogText(item?.notes, 1_000) || undefined,
            })).filter((item: { label: string; publicationNumber: string }) => item.label || item.publicationNumber).slice(0, 50)
            : [];
        const confidenceValue = Number(raw.confidence);
        const confidence = Number.isFinite(confidenceValue)
            ? Math.max(0, Math.min(1, confidenceValue))
            : undefined;

        return {
            schemaVersion: 1,
            sourceScope,
            documentKind: this.normalizeCatalogText(raw.documentKind, 100) || "other",
            category: this.normalizeCatalogText(raw.category, 200) || "其他文件",
            summary: this.normalizeCatalogText(raw.summary, 2_000),
            keyContent,
            caseFields,
            additionalFields,
            citedReferences,
            workflowSignal: this.normalizeWorkflowSignal(raw.workflowSignal),
            confidence,
            notes: this.normalizeCatalogText(raw.notes, 2_000),
            needsReview: raw.needsReview === true,
            extractedAt: new Date().toISOString(),
        };
    }

    private mergeExtractedMeta(
        existing: StoredDocumentExtractedMeta | undefined,
        next: StoredDocumentExtractedMeta
    ): StoredDocumentExtractedMeta {
        if (!existing || next.sourceScope !== "full") return next;

        const caseFields = { ...existing.caseFields, ...next.caseFields };
        for (const [name, field] of Object.entries(existing.caseFields)) {
            if (field?.reviewed) caseFields[name as keyof typeof caseFields] = field;
        }

        const mergeUnique = <T>(left: T[], right: T[], key: (item: T) => string): T[] => {
            const merged = new Map<string, T>();
            for (const item of [...left, ...right]) merged.set(key(item), item);
            return Array.from(merged.values());
        };

        return {
            ...next,
            documentKind: next.documentKind || existing.documentKind,
            category: next.category || existing.category,
            summary: next.summary || existing.summary,
            keyContent: next.keyContent.length > 0 ? next.keyContent : existing.keyContent,
            caseFields,
            additionalFields: mergeUnique(
                existing.additionalFields ?? [],
                next.additionalFields ?? [],
                item => `${item.label}\u0000${item.value}`
            ).slice(0, 30),
            citedReferences: mergeUnique(
                existing.citedReferences ?? [],
                next.citedReferences ?? [],
                item => `${item.label}\u0000${item.publicationNumber}`
            ).slice(0, 50),
            notes: next.notes || existing.notes,
            workflowSignal: next.workflowSignal?.verified ? next.workflowSignal : existing.workflowSignal,
            needsReview: next.needsReview,
        };
    }

    private async propagateFullMetaToDuplicateDocuments(
        current: StoredDocument | null,
        meta: StoredDocumentExtractedMeta,
    ): Promise<void> {
        if (!current?.contentHash || !current.lawyerId || meta.sourceScope !== "full") return;
        const duplicates = await this.store.documents.find({
            lawyerId: current.lawyerId,
            contentHash: current.contentHash,
            id: { $ne: current.id },
        }).project({
            _id: 0,
            id: 1,
            caseId: 1,
            workspaceCaseId: 1,
            extractedMeta: 1,
        }).toArray();

        for (const duplicate of duplicates) {
            const mergedMeta = this.mergeExtractedMeta(duplicate.extractedMeta, meta);
            const caseNumber = this.verifiedCaseValue(mergedMeta, "caseNumber");
            const replyDeadline = this.verifiedCaseValue(mergedMeta, "replyDeadline");
            await this.store.documents.updateOne(
                { id: duplicate.id, lawyerId: current.lawyerId },
                {
                    $set: {
                        type: mergedMeta.documentKind,
                        extractedMeta: mergedMeta,
                        catalogStatus: "completed",
                        catalogUpdatedAt: mergedMeta.extractedAt,
                        ...(caseNumber ? { caseNumber } : {}),
                        ...(replyDeadline ? { replyDeadline } : {}),
                    },
                    $unset: { catalogError: "" },
                },
            );
            const linkedCaseId = duplicate.workspaceCaseId || duplicate.caseId;
            if (linkedCaseId) {
                await this.applyExtractedMetaToCase(linkedCaseId, mergedMeta, {
                    previousDocumentSummary: duplicate.extractedMeta?.summary,
                });
            }
        }
    }

    private async getDocumentOcrPrompt(): Promise<string | undefined> {
        if (typeof this.agentClientService.getDocumentOcrPrompt !== "function") {
            // Rolling deploys and isolated unit harnesses may briefly expose an older
            // client. Provider defaults keep ingestion available until both services align.
            return undefined;
        }
        if (!this.documentOcrPrompt) {
            this.documentOcrPrompt = this.agentClientService.getDocumentOcrPrompt();
        }
        try {
            return await this.documentOcrPrompt;
        } catch (error) {
            this.documentOcrPrompt = undefined;
            throw error;
        }
    }

    private async getDocumentLayoutOcrPrompt(): Promise<string | undefined> {
        if (typeof this.agentClientService.getDocumentLayoutOcrPrompt !== "function") return undefined;
        if (!this.documentLayoutOcrPrompt) {
            this.documentLayoutOcrPrompt = this.agentClientService.getDocumentLayoutOcrPrompt();
        }
        try {
            return await this.documentLayoutOcrPrompt;
        } catch (error) {
            this.documentLayoutOcrPrompt = undefined;
            console.warn(`[DocumentService] Layout OCR prompt unavailable; using text OCR: ${(error as Error)?.message || error}`);
            return undefined;
        }
    }

    private verifiedCaseValue(
        meta: StoredDocumentExtractedMeta,
        name: keyof StoredDocumentExtractedMeta["caseFields"]
    ): string {
        const field = meta.caseFields[name];
        return field?.verified ? field.value : "";
    }

    private async applyExtractedMetaToCase(
        caseId: string,
        meta: StoredDocumentExtractedMeta,
        options?: { previousDocumentSummary?: string },
    ): Promise<void> {
        const current = await this.store.cases.findOne({ id: caseId });
        if (!current) return;

        const update: Partial<StoredCase> = {};
        const caseNumber = this.verifiedCaseValue(meta, "caseNumber");
        const caseTitle = this.verifiedCaseValue(meta, "caseTitle");
        const applicant = this.verifiedCaseValue(meta, "applicant");
        const inventor = this.verifiedCaseValue(meta, "inventor");
        const patentAgency = this.verifiedCaseValue(meta, "patentAgency");
        const patentAgent = this.verifiedCaseValue(meta, "patentAgent");
        const filingDate = this.verifiedCaseValue(meta, "filingDate");
        const oaIssueDate = this.verifiedCaseValue(meta, "oaIssueDate");
        const replyDeadline = this.verifiedCaseValue(meta, "replyDeadline");
        const examiner = this.verifiedCaseValue(meta, "examiner");
        const examinationRound = this.verifiedCaseValue(meta, "examinationRound");

        const reviewed = (name: keyof StoredDocumentExtractedMeta["caseFields"]) => meta.caseFields[name]?.reviewed === true;
        const placeholderTitles = new Set(["", "新建案件", "新案件", "New Case", "Untitled Case"]);
        if (caseNumber && (!current.patentNo || reviewed("caseNumber"))) update.patentNo = caseNumber;
        if (caseTitle && (placeholderTitles.has(current.title.trim()) || reviewed("caseTitle"))) update.title = caseTitle;
        if (applicant && (!current.applicant || reviewed("applicant"))) update.applicant = applicant;
        if (inventor && (!current.inventor || reviewed("inventor"))) update.inventor = inventor;
        if (patentAgency && (!current.patentAgency || reviewed("patentAgency"))) update.patentAgency = patentAgency;
        if (patentAgent && (!current.patentAgent || reviewed("patentAgent"))) update.patentAgent = patentAgent;
        if (filingDate && (!current.filingDate || reviewed("filingDate"))) update.filingDate = filingDate;
        if (oaIssueDate && (!current.oaIssueDate || reviewed("oaIssueDate"))) update.oaIssueDate = oaIssueDate;
        if (replyDeadline && (!current.replyDeadline || reviewed("replyDeadline"))) {
            update.replyDeadline = replyDeadline;
            const deadlineTime = Date.parse(replyDeadline);
            if (!Number.isNaN(deadlineTime)) update.deadlineAt = new Date(deadlineTime).toISOString();
        }
        if (examiner && (!current.examiner || reviewed("examiner"))) update.examiner = examiner;
        if (examinationRound && (!current.examType || reviewed("examinationRound"))) update.examType = examinationRound;
        const caseSummaryStillMatchesPreviousCatalog = Boolean(
            current.summary &&
            options?.previousDocumentSummary &&
            current.summary.trim() === options.previousDocumentSummary.trim()
        );
        if (meta.summary && (!current.summary || caseSummaryStillMatchesPreviousCatalog)) update.summary = meta.summary;
        const workflowSignal = meta.workflowSignal?.verified && !meta.needsReview
            ? meta.workflowSignal.value
            : "none";
        if (workflowSignal === "authorization_complete") {
            update.workflowStatus = "authorized";
            update.status = "closed";
        } else if (workflowSignal === "oa_pending" && current.workflowStatus !== "authorized") {
            update.workflowStatus = "oa_pending";
            update.status = "active";
        } else if (
            workflowSignal === "translation_review" &&
            current.workflowStatus !== "oa_pending" &&
            current.workflowStatus !== "authorized"
        ) {
            update.workflowStatus = "translation_review";
            update.status = "active";
        } else if (!meta.needsReview && (oaIssueDate || replyDeadline || examinationRound) && current.workflowStatus !== "authorized") {
            update.status = "active";
        }

        if (Object.keys(update).length === 0) return;
        update.updatedAt = new Date().toISOString();
        await this.store.cases.updateOne({ id: caseId }, { $set: update });
        console.log(`[DocumentService] Applied verified catalog fields to case ${caseId}:`, Object.keys(update));
    }

    private async autoArchiveDocument(
        docId: string,
        lawyerId: string,
        meta: StoredDocumentExtractedMeta,
    ): Promise<void> {
        const document = await this.store.documents.findOne({ id: docId, lawyerId });
        if (!document || !["pending", "processing"].includes(document.autoArchiveStatus || "")) return;

        await this.store.documents.updateOne(
            { id: docId, lawyerId },
            {
                $set: {
                    autoArchiveStatus: "processing",
                    processingStage: "catalog_extracting",
                    processingProgress: { label: "AI 正在判断归档案件", percent: 92 },
                },
                $unset: { autoArchiveReason: "" },
            },
        );

        const candidates = await this.store.cases.find({
            lawyerId,
            status: { $nin: ["archived"] },
        }).project({
            _id: 0,
            id: 1,
            title: 1,
            patentNo: 1,
            applicant: 1,
            filingDate: 1,
            summary: 1,
            status: 1,
        }).sort({ updatedAt: -1 }).limit(100).toArray();

        if (candidates.length === 0) {
            await this.store.documents.updateOne(
                { id: docId, lawyerId },
                {
                    $set: {
                        autoArchiveStatus: "unfiled",
                        autoArchiveReason: "当前没有可归档的案件",
                        processingStage: "completed",
                        processingProgress: { label: "轻量目录已完成，等待手动归档", percent: 100 },
                    },
                },
            );
            return;
        }

        try {
            const decision = await this.agentClientService.selectDocumentArchiveCase({
                document: {
                    filename: document.filename,
                    category: meta.category,
                    summary: meta.summary,
                    keyContent: meta.keyContent,
                    caseFields: meta.caseFields,
                    additionalFields: meta.additionalFields,
                },
                cases: candidates,
            });
            const candidateIds = new Set(candidates.map((item) => item.id));
            const selectedCaseId = typeof decision?.caseId === "string" && candidateIds.has(decision.caseId)
                ? decision.caseId
                : null;
            const shouldLink = decision?.action === "link" && selectedCaseId;
            const reason = String(decision?.reason || (shouldLink ? "AI 根据轻量目录完成归档" : "没有足够证据匹配现有案件")).slice(0, 500);
            await this.store.documents.updateOne(
                { id: docId, lawyerId },
                {
                    $set: {
                        ...(shouldLink ? { workspaceCaseId: selectedCaseId } : {}),
                        autoArchiveStatus: shouldLink ? "linked" : "unfiled",
                        autoArchiveReason: reason,
                        processingStage: "completed",
                        processingProgress: {
                            label: shouldLink ? "AI 自动归档已完成" : "轻量目录已完成，等待手动归档",
                            percent: 100,
                        },
                    },
                },
            );
            if (shouldLink) await this.applyExtractedMetaToCase(selectedCaseId, meta);
        } catch (error: any) {
            await this.store.documents.updateOne(
                { id: docId, lawyerId },
                {
                    $set: {
                        autoArchiveStatus: "failed",
                        autoArchiveReason: error?.message || "AI 自动归档失败",
                        processingStage: "completed",
                        processingProgress: { label: "轻量目录已完成，自动归档待重试", percent: 100 },
                    },
                },
            );
        }
    }

    private async extractAndPersistDocumentIntelligence(
        docId: string,
        caseId: string,
        filename: string,
        text: string,
        sourceScope: "catalog" | "full"
    ): Promise<void> {
        const running = this.catalogExtractions.get(docId);
        if (running) return running;

        const extraction = (async () => {
            const current = await this.store.documents.findOne({ id: docId });
            if (current?.extractedMeta) {
                const existing = current.extractedMeta;
                if (existing.sourceScope === "full" || sourceScope === "catalog") {
                    if (current.catalogStatus !== "completed") await this.setCatalogStatus(docId, "completed");
                    if (current.autoArchiveStatus === "pending") {
                        await this.autoArchiveDocument(docId, current.lawyerId, existing);
                    }
                    return;
                }
            }

            await this.setCatalogStatus(docId, "processing");
            const data = await this.agentClientService.extractDocumentIntelligence({
                filename,
                text: sourceScope === "catalog" ? this.buildCatalogSample(text) : text,
                sourceScope,
            });
            if (!data) throw new Error("Document catalog model returned no structured data");

            const meta = this.mergeExtractedMeta(current?.extractedMeta, this.normalizeExtractedMeta(data, sourceScope));
            const caseNumber = this.verifiedCaseValue(meta, "caseNumber");
            const replyDeadline = this.verifiedCaseValue(meta, "replyDeadline");
            await this.store.documents.updateOne(
                { id: docId },
                {
                    $set: {
                        type: meta.documentKind,
                        extractedMeta: meta,
                        catalogStatus: "completed",
                        catalogUpdatedAt: meta.extractedAt,
                        ...(caseNumber ? { caseNumber } : {}),
                        ...(replyDeadline ? { replyDeadline } : {}),
                    },
                    $unset: { catalogError: "" },
                }
            );
            await this.propagateFullMetaToDuplicateDocuments(current, meta);
            await this.applyExtractedMetaToCase(caseId, meta, {
                previousDocumentSummary: current?.extractedMeta?.summary,
            });
            const latest = await this.store.documents.findOne(
                { id: docId },
                { projection: { deepRequestedAt: 1, lawyerId: 1, autoArchiveStatus: 1 } },
            );
            if (latest?.autoArchiveStatus === "pending") {
                await this.autoArchiveDocument(docId, latest.lawyerId, meta);
            }
            if (!latest?.deepRequestedAt && latest?.autoArchiveStatus !== "pending") {
                await this.setProcessingProgress(docId, "completed", "轻量目录已完成", 100);
            }
        })();

        this.catalogExtractions.set(docId, extraction);
        try {
            await extraction;
        } finally {
            this.catalogExtractions.delete(docId);
        }
    }

    async listDocuments(caseId: string, lawyerId: string) {
        return this.store.documents.find({
            lawyerId,
            $or: [
                { caseId },
                { workspaceCaseId: caseId }
            ]
        }).sort({ uploadedAt: -1 }).toArray();
    }

    private async getPdfPageCount(pdfPath: string): Promise<number> {
        const output = await this.runCommandOutput("pdfinfo", [pdfPath], "PDF metadata read");
        const pageLine = output.split(/\r?\n/).find(line => line.trimStart().startsWith("Pages:"));
        const count = Number(pageLine?.slice(pageLine.indexOf(":") + 1).trim());
        if (!Number.isFinite(count) || count < 1) throw new Error("PDF page count is unavailable");
        return Math.floor(count);
    }

    async renderDocumentPageImage(docId: string, pageNumber: number): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        if (path.extname(doc.filename).toLowerCase() !== ".pdf") {
            throw new HttpException("Page image rendering is only available for PDF documents", HttpStatus.BAD_REQUEST);
        }
        if (!Number.isInteger(pageNumber) || pageNumber < 1) {
            throw new HttpException("PDF page number is out of range", HttpStatus.BAD_REQUEST);
        }

        const pageDir = `${doc.storagePath}.pages`;
        const outputPath = path.join(pageDir, `page-${String(pageNumber).padStart(4, "0")}.png`);
        try {
            await fs.access(outputPath);
            return outputPath;
        } catch {
            // Render below.
        }

        const renderKey = `${doc.storagePath}:${pageNumber}`;
        let render = this.pageImageRenders.get(renderKey);
        if (!render) {
            render = (async () => {
                const totalPages = await this.getPdfPageCount(doc.storagePath);
                if (pageNumber > totalPages) {
                    throw new HttpException("PDF page number is out of range", HttpStatus.BAD_REQUEST);
                }
                await fs.mkdir(pageDir, { recursive: true });
                const outputPrefix = path.join(pageDir, `page-${String(pageNumber).padStart(4, "0")}`);
                await this.runCommand(
                    "pdftoppm",
                    ["-f", String(pageNumber), "-l", String(pageNumber), "-singlefile", "-png", "-r", "144", doc.storagePath, outputPrefix],
                    `PDF page image render ${pageNumber}`,
                );
                await fs.access(outputPath);
                return outputPath;
            })();
            this.pageImageRenders.set(renderKey, render);
        }
        try {
            return await render;
        } finally {
            this.pageImageRenders.delete(renderKey);
        }
    }

    async getDocumentTranslationLayout(docId: string): Promise<TranslationLayoutDocument | undefined> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        return this.readLayoutCache(doc.storagePath);
    }

    async renderDocumentLayoutBlockImage(
        docId: string,
        pageNumber: number,
        blockId: string,
    ): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const layout = await this.readLayoutCache(doc.storagePath);
        const page = layout?.pages.find(candidate => candidate.pageNumber === pageNumber);
        const block = page?.blocks.find(candidate => candidate.id === blockId);
        if (!page || !block) {
            throw new NotFoundException("Document layout block not found");
        }
        const mediaGroup = resolveTranslationLayoutMediaGroup(page, blockId);
        if (!mediaGroup) {
            throw new HttpException("Only preserved media blocks can be rendered", HttpStatus.BAD_REQUEST);
        }

        return this.renderDocumentLayoutRegionImage(
            doc,
            page,
            mediaGroup.cropBox2d,
            `block-${block.id}`,
        );
    }

    async renderTranslatedDocumentLayoutBlockImage(
        docId: string,
        pageNumber: number,
        blockId: string,
        translationTargets: Readonly<Record<string, string>>,
        translationBlockTargets: Readonly<Record<string, string>> = {},
    ): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const layout = await this.readLayoutCache(doc.storagePath);
        const page = layout?.pages.find(candidate => candidate.pageNumber === pageNumber);
        const mediaGroup = page ? resolveTranslationLayoutMediaGroup(page, blockId) : null;
        if (!page || !mediaGroup) {
            throw new NotFoundException("Document layout media block not found");
        }
        const relatedIds = new Set(mediaGroup.figureTextBlockIds);
        const figureTextBlocks = page.blocks.filter(block => relatedIds.has(block.id));
        return this.renderDocumentLayoutRegionImage(
            doc,
            page,
            mediaGroup.cropBox2d,
            `translated-block-${blockId}`,
            figureTextBlocks,
            translationTargets,
            translationBlockTargets,
            layout?.pages.flatMap(layoutPage => layoutPage.blocks) ?? [],
        );
    }

    async renderTranslatedDocumentLayoutPageImage(
        docId: string,
        pageNumber: number,
        translationTargets: Readonly<Record<string, string>>,
        translationBlockTargets: Readonly<Record<string, string>> = {},
    ): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const layout = await this.readLayoutCache(doc.storagePath);
        const page = layout?.pages.find(candidate => candidate.pageNumber === pageNumber);
        if (!page) throw new NotFoundException("Document layout page not found");
        const headerBand = resolveTranslationLayoutPageBand(page, "header");
        const footerBand = resolveTranslationLayoutPageBand(page, "footer");
        return this.renderDocumentLayoutRegionImage(
            doc,
            page,
            [headerBand[2], 0, footerBand[0], 1000],
            "translated-page",
            page.blocks.filter(block => block.kind === "figure_text"),
            translationTargets,
            translationBlockTargets,
            layout?.pages.flatMap(layoutPage => layoutPage.blocks) ?? [],
        );
    }

    async renderDocumentLayoutPageBandImage(
        docId: string,
        pageNumber: number,
        band: TranslationLayoutPageBand,
    ): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const layout = await this.readLayoutCache(doc.storagePath);
        const page = layout?.pages.find(candidate => candidate.pageNumber === pageNumber);
        if (!page) throw new NotFoundException("Document layout page not found");
        return this.renderDocumentLayoutRegionImage(
            doc,
            page,
            resolveTranslationLayoutPageBand(page, band),
            `page-${band}`,
        );
    }

    private async renderDocumentLayoutRegionImage(
        doc: StoredDocument,
        page: TranslationLayoutPage,
        cropBox2d: TranslationLayoutBox,
        regionKey: string,
        translatedBlocks: TranslationLayoutBlock[] = [],
        translationTargets: Readonly<Record<string, string>> = {},
        translationBlockTargets: Readonly<Record<string, string>> = {},
        fallbackTranslatedBlocks: TranslationLayoutBlock[] = [],
    ): Promise<string> {
        const effectiveTranslatedBlocks = dedupeTranslatedFigureBlocks(
            translatedBlocks,
            translationTargets,
            translationBlockTargets,
        );
        const normalizationRotation = resolveTranslatedFigureNormalizationRotation(effectiveTranslatedBlocks);
        const translatedPayload: Record<string, string> = {};
        for (const block of effectiveTranslatedBlocks) {
            const target = String(
                (block.segmentId ? translationTargets[block.segmentId] : undefined)
                ?? translationBlockTargets[block.id]
                ?? "",
            );
            if (target.trim()) translatedPayload[block.id] = target;
        }
        const fallbackTranslationDictionary = fallbackTranslatedBlocks.flatMap(block => {
            if (block.kind !== "figure_text" || !block.translate || !block.text.trim()) return [];
            const target = String(
                (block.segmentId ? translationTargets[block.segmentId] : undefined)
                ?? translationBlockTargets[block.id]
                ?? "",
            ).trim();
            return target ? [[block.text, target]] : [];
        });
        const cropSignature = crypto
            .createHash("sha256")
            .update(JSON.stringify({
                rendererVersion: "translated-layout-v27",
                page: page.pageNumber,
                regionKey,
                cropBox2d,
                normalizationRotation,
                translatedBlockGeometry: effectiveTranslatedBlocks.map(block => ({
                    id: block.id,
                    box2d: block.box2d,
                    rotation: block.rotation,
                })),
                translatedPayload,
                fallbackTranslationDictionary,
            }))
            .digest("hex")
            .slice(0, 20);
        const blockDir = `${doc.storagePath}.pages.blocks`;
        const outputPath = path.join(
            blockDir,
            `page-${String(page.pageNumber).padStart(4, "0")}-${cropSignature}.png`,
        );
        try {
            await fs.access(outputPath);
            return outputPath;
        } catch {
            // Render below.
        }

        const pageImagePath = await this.renderDocumentPageImage(doc.id, page.pageNumber);
        const renderKey = `${doc.storagePath}:${page.pageNumber}:${cropSignature}`;
        let render = this.layoutBlockImageRenders.get(renderKey);
        if (!render) {
            render = (async () => {
                const metadata = await sharp(pageImagePath).metadata();
                const imageWidth = metadata.width;
                const imageHeight = metadata.height;
                if (!imageWidth || !imageHeight) {
                    throw new Error("Rendered PDF page has no readable dimensions");
                }

                const [yMin, xMin, yMax, xMax] = cropBox2d;
                const left = Math.max(0, Math.floor((xMin / 1000) * imageWidth));
                const top = Math.max(0, Math.floor((yMin / 1000) * imageHeight));
                const right = Math.min(imageWidth, Math.ceil((xMax / 1000) * imageWidth));
                const bottom = Math.min(imageHeight, Math.ceil((yMax / 1000) * imageHeight));
                if (right <= left || bottom <= top) {
                    throw new HttpException("Document layout region has an invalid crop box", HttpStatus.BAD_REQUEST);
                }

                await fs.mkdir(blockDir, { recursive: true });
                const sourceRegion = await sharp(pageImagePath).extract({
                        left,
                        top,
                        width: right - left,
                        height: bottom - top,
                    })
                    .png()
                    .toBuffer();
                let normalizedSourcePipeline = sharp(sourceRegion);
                if (normalizationRotation) {
                    normalizedSourcePipeline = normalizedSourcePipeline.rotate(
                        normalizationRotation,
                        { background: "#ffffff" },
                    );
                }
                const normalizedSourceRegion = await normalizedSourcePipeline.png().toBuffer();
                let renderedRegion = normalizationRotation
                    ? normalizedSourceRegion
                    : sourceRegion;
                const overlayWidth = normalizationRotation === 90 || normalizationRotation === 270
                    ? bottom - top
                    : right - left;
                const overlayHeight = normalizationRotation === 90 || normalizationRotation === 270
                    ? right - left
                    : bottom - top;
                const overlay = buildTranslatedFigureOverlaySvg(
                    effectiveTranslatedBlocks,
                    translationTargets,
                    cropBox2d,
                    overlayWidth,
                    overlayHeight,
                    translationBlockTargets,
                    normalizationRotation,
                );
                if (overlay) {
                    renderedRegion = await compositeTranslatedFigureOverlay(renderedRegion, overlay);
                }
                if (
                    overlay
                    && normalizationRotation
                    && effectiveTranslatedBlocks.some(block =>
                        block.kind === "figure_text"
                        && block.translate
                        && Boolean(translatedPayload[block.id])
                    )
                ) {
                    renderedRegion = await this.repairTranslatedFigureResiduals(
                        renderedRegion,
                        normalizedSourceRegion,
                        blockDir,
                        cropSignature,
                        effectiveTranslatedBlocks,
                        translationTargets,
                        translationBlockTargets,
                        cropBox2d,
                        normalizationRotation,
                        fallbackTranslatedBlocks,
                    );
                }
                await fs.writeFile(outputPath, renderedRegion);
                await fs.access(outputPath);
                return outputPath;
            })();
            this.layoutBlockImageRenders.set(renderKey, render);
        }
        try {
            return await render;
        } finally {
            this.layoutBlockImageRenders.delete(renderKey);
        }
    }

    private async repairTranslatedFigureResiduals(
        renderedRegion: Buffer,
        sourceRegion: Buffer,
        blockDir: string,
        cropSignature: string,
        translatedBlocks: TranslationLayoutBlock[],
        translationTargets: Readonly<Record<string, string>>,
        translationBlockTargets: Readonly<Record<string, string>>,
        cropBox2d: TranslationLayoutBox,
        normalizationRotation: 0 | 90 | 180 | 270,
        fallbackTranslatedBlocks: TranslationLayoutBlock[],
    ): Promise<Buffer> {
        const tesseractPath = path.join(blockDir, `tesseract-source-${cropSignature}.png`);
        try {
            await fs.writeFile(tesseractPath, sourceRegion);
            const metadata = await sharp(sourceRegion).metadata();
            if (!metadata.width || !metadata.height) return renderedRegion;
            const tsv = await this.runCommandOutput(
                "tesseract",
                [tesseractPath, "stdout", "--psm", "11", "tsv"],
                "Translated figure word-box OCR",
            );
            const sourceAuditPage = parseTesseractFigureTextLayout(
                tsv,
                metadata.width,
                metadata.height,
            );
            const sourceCorrections = resolveTranslatedFigureResidualCorrections(
                [sourceAuditPage],
                translatedBlocks,
                translationTargets,
                translationBlockTargets,
                cropBox2d,
                normalizationRotation,
                fallbackTranslatedBlocks,
                true,
            );
            const fittedBlocks = await expandTranslatedFigureBlocksToDetectedCells(
                sourceCorrections.blocks,
                sourceRegion,
            );
            const coverOverlay = buildTranslatedFigureCoverOverlaySvg(
                sourceCorrections.sourceBoxes,
                metadata.width,
                metadata.height,
            );
            if (!coverOverlay) return renderedRegion;
            let repairedRegion = await compositeTranslatedFigureOverlay(sourceRegion, coverOverlay);
            repairedRegion = await restoreTranslatedFigureLineArt(repairedRegion, sourceRegion);
            const translatedOverlay = buildTranslatedFigureOverlaySvg(
                fittedBlocks,
                sourceCorrections.targets,
                [0, 0, 1000, 1000],
                metadata.width,
                metadata.height,
                {},
                0,
                false,
            );
            if (translatedOverlay) {
                repairedRegion = await compositeTranslatedFigureOverlay(repairedRegion, translatedOverlay);
            }
            console.log(
                `[DocumentLayout] translated_figure_residuals_repaired `
                + `signature=${cropSignature} tesseractLines=${sourceAuditPage.blocks.length} `
                + `sourceCovers=${sourceCorrections.sourceBoxes.length}`,
            );
            return repairedRegion;
        } catch (error: any) {
            console.warn(
                `[DocumentLayout] translated_figure_residual_audit_failed signature=${cropSignature} `
                + `error=${String(error?.message || error).slice(0, 500)}`,
            );
            return renderedRegion;
        } finally {
            await Promise.all([
                fs.rm(tesseractPath, { force: true }),
            ]).catch(() => undefined);
        }
    }

    private async extractPdfCatalogText(pdfPath: string, filename: string): Promise<string> {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "flowmind-catalog-pdf-"));
        try {
            const pageCount = await this.getPdfPageCount(pdfPath);
            const firstEnd = Math.min(3, pageCount);
            const selectedRanges: Array<[number, number, string]> = [[1, firstEnd, "first"]];
            if (pageCount > firstEnd) selectedRanges.push([pageCount, pageCount, "last"]);

            const nativeParts: string[] = [];
            for (const [start, end, label] of selectedRanges) {
                const outputPath = path.join(tempDir, `${label}.txt`);
                await this.runCommand(
                    "pdftotext",
                    ["-f", String(start), "-l", String(end), "-layout", pdfPath, outputPath],
                    "PDF catalog text extraction"
                );
                const part = await this.readCachedText(outputPath);
                if (part) nativeParts.push(`[${label} pages ${start}-${end}]\n${part}`);
            }
            const nativeText = nativeParts.join("\n\n");
            if (hasMeaningfulExtractedText(nativeText) && nativeText.replace(/\s+/g, "").length >= 80) {
                return nativeText;
            }

            // A catalog is only a quick preview. OCRing first 3 + last pages in
            // parallel competed with exact/full OCR and could occupy the provider
            // for several minutes. One cover page is sufficient for best-effort
            // metadata; exact extraction later upgrades the catalog from full text.
            const coverPattern = path.join(tempDir, "cover-%d.pdf");
            await this.runCommand(
                "pdfseparate",
                ["-f", "1", "-l", "1", pdfPath, coverPattern],
                "PDF catalog cover-page selection"
            );
            const coverPage = path.join(tempDir, "cover-1.pdf");
            const coverText = await this.extractTextWithOcrFallback(
                coverPage,
                `${filename}-catalog-cover.pdf`,
                undefined,
                { includePageMarkers: false },
            );
            return `[catalog cover page]\n${coverText.trim()}`;
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    }

    async listWorkspaceDocuments(lawyerId: string) {
        await this.ensureContentIdentityBackfill();
        const documents = await this.store.documents
            .find({ lawyerId })
            .project({
                _id: 0,
                id: 1,
                caseId: 1,
                workspaceCaseId: 1,
                filename: 1,
                type: 1,
                parseStatus: 1,
                parseError: 1,
                deepRequestedAt: 1,
                ragStatus: 1,
                contentHash: 1,
                registryId: 1,
                catalogStatus: 1,
                catalogError: 1,
                catalogUpdatedAt: 1,
                caseNumber: 1,
                replyDeadline: 1,
                extractedMeta: 1,
                reviewStatus: 1,
                sizeBytes: 1,
                uploadedAt: 1,
                processingStage: 1,
                processingProgress: 1,
                autoArchiveStatus: 1,
                autoArchiveReason: 1,
            })
            .sort({ uploadedAt: -1 })
            .limit(WORKSPACE_DOCUMENT_LIST_LIMIT)
            .toArray();
        const grouped = new Map<string, StoredDocument & { linkedCaseIds: string[]; duplicateCount: number }>();
        for (const document of documents) {
            const identity = document.contentHash || document.registryId || document.id;
            const linkedCaseId = document.workspaceCaseId || document.caseId;
            const existing = grouped.get(identity);
            if (!existing) {
                grouped.set(identity, {
                    ...(document as StoredDocument),
                    linkedCaseIds: linkedCaseId ? [linkedCaseId] : [],
                    duplicateCount: 1,
                });
                continue;
            }
            existing.duplicateCount += 1;
            if (linkedCaseId && !existing.linkedCaseIds.includes(linkedCaseId)) {
                existing.linkedCaseIds.push(linkedCaseId);
            }
            if (preferWorkspaceDocument(document, existing)) {
                grouped.set(identity, {
                    ...(document as StoredDocument),
                    linkedCaseIds: existing.linkedCaseIds,
                    duplicateCount: existing.duplicateCount,
                });
            }
        }
        return Array.from(grouped.values());
    }

    async listDocumentCatalog(caseId: string, lawyerId: string) {
        return this.store.documents.find({
            lawyerId,
            $or: [{ caseId }, { workspaceCaseId: caseId }]
        }).project({
            _id: 0,
            id: 1,
            filename: 1,
            catalogStatus: 1,
            extractedMeta: 1,
            uploadedAt: 1,
        }).sort({ uploadedAt: -1 }).limit(100).toArray();
    }

    async reviewDocumentCatalog(
        docId: string,
        lawyerId: string,
        input: {
            category?: string;
            summary?: string;
            notes?: string;
            caseFields?: Partial<Record<
                "caseNumber" | "caseTitle" | "applicant" | "inventor" | "patentAgency" | "patentAgent" | "filingDate" | "oaIssueDate" | "replyDeadline" | "examiner" | "examinationRound",
                string
            >>;
            additionalFields?: Array<{ label?: string; value?: string }>;
        }
    ) {
        const document = await this.store.documents.findOne({ id: docId, lawyerId });
        if (!document) throw new NotFoundException("Document not found");

        const existing = document.extractedMeta;
        const caseFields: StoredDocumentExtractedMeta["caseFields"] = { ...(existing?.caseFields ?? {}) };
        const names = [
            "caseNumber",
            "caseTitle",
            "applicant",
            "inventor",
            "patentAgency",
            "patentAgent",
            "filingDate",
            "oaIssueDate",
            "replyDeadline",
            "examiner",
            "examinationRound",
        ] as const;
        for (const name of names) {
            if (!input.caseFields || !(name in input.caseFields)) continue;
            const value = this.normalizeCatalogText(input.caseFields[name], 500);
            if (!value) {
                delete caseFields[name];
                continue;
            }
            caseFields[name] = {
                value,
                evidence: "用户人工核对",
                verified: true,
                reviewed: true,
            };
        }

        const reviewedAdditionalFields = Array.isArray(input.additionalFields)
            ? input.additionalFields.map(item => ({
                label: this.normalizeCatalogText(item?.label, 200),
                value: this.normalizeCatalogText(item?.value, 2_000),
            })).filter(item => item.label && item.value).slice(0, 30)
            : existing?.additionalFields ?? [];
        const now = new Date().toISOString();
        const meta: StoredDocumentExtractedMeta = {
            schemaVersion: 1,
            sourceScope: existing?.sourceScope ?? "catalog",
            documentKind: existing?.documentKind ?? "other",
            category: this.normalizeCatalogText(input.category, 200) || existing?.category || "其他文件",
            summary: this.normalizeCatalogText(input.summary, 2_000) || existing?.summary || "",
            keyContent: existing?.keyContent ?? [],
            caseFields,
            additionalFields: reviewedAdditionalFields,
            citedReferences: existing?.citedReferences ?? [],
            workflowSignal: existing?.workflowSignal,
            confidence: existing?.confidence,
            notes: this.normalizeCatalogText(input.notes, 2_000) || existing?.notes || "",
            needsReview: false,
            extractedAt: now,
        };
        const caseNumber = this.verifiedCaseValue(meta, "caseNumber");
        const replyDeadline = this.verifiedCaseValue(meta, "replyDeadline");
        await this.store.documents.updateOne(
            { id: docId, lawyerId },
            {
                $set: {
                    extractedMeta: meta,
                    catalogStatus: "completed",
                    catalogUpdatedAt: now,
                    reviewStatus: "approved",
                    ...(caseNumber ? { caseNumber } : {}),
                    ...(replyDeadline ? { replyDeadline } : {}),
                },
                $unset: { catalogError: "" },
            }
        );

        const workspaceCaseId = document.workspaceCaseId || document.caseId;
        await this.applyExtractedMetaToCase(workspaceCaseId, meta);
        return {
            id: document.id,
            catalogStatus: "completed",
            reviewStatus: "approved",
            extractedMeta: meta,
        };
    }

    async linkDocumentToCase(docId: string, lawyerId: string, caseId: string) {
        const document = await this.store.documents.findOne({ id: docId, lawyerId });
        if (!document) throw new NotFoundException("Document not found");

        await this.store.documents.updateOne(
            { id: docId, lawyerId },
            {
                $set: { workspaceCaseId: caseId },
                $unset: { autoArchiveStatus: "", autoArchiveReason: "" },
            }
        );
        if (document.extractedMeta) {
            await this.applyExtractedMetaToCase(caseId, document.extractedMeta);
        } else {
            await this.queueDocumentCatalog(docId).catch(() => {});
        }
        return { id: document.id, caseId: document.caseId, workspaceCaseId: caseId };
    }

    async linkDocumentsToCase(docIds: string[], lawyerId: string, caseId: string) {
        const uniqueIds = Array.from(new Set(docIds.filter(Boolean)));
        for (const docId of uniqueIds) {
            await this.linkDocumentToCase(docId, lawyerId, caseId);
        }
        return { linked: uniqueIds.length };
    }

    async unlinkDocumentFromCase(caseId: string, lawyerId: string, docId: string) {
        const document = await this.store.documents.findOne({ id: docId, lawyerId });
        if (!document) throw new NotFoundException("Document not found");
        const linkedCaseId = document.workspaceCaseId || document.caseId;
        if (linkedCaseId !== caseId) throw new NotFoundException("Document is not linked to this case");

        const unfiledCaseId = `unfiled_${lawyerId}`;
        await this.store.documents.updateOne(
            { id: docId, lawyerId },
            {
                $set: {
                    caseId: unfiledCaseId,
                    autoArchiveStatus: "unfiled",
                    autoArchiveReason: "Removed from its case by the user; the file is still available in the file center.",
                },
                $unset: { workspaceCaseId: "" },
            },
        );
        return { id: docId, caseId: unfiledCaseId, workspaceCaseId: null, status: "unfiled" };
    }

    async deleteDocument(caseId: string, lawyerId: string, docId: string) {
        const doc = await this.store.documents.findOne({ id: docId, lawyerId });
        if (!doc) return { status: "deleted" };
        const linkedCaseId = doc.workspaceCaseId || doc.caseId;
        if (linkedCaseId !== caseId) throw new NotFoundException("Document is not linked to this case");

        const sharedPhysicalFile = await this.store.documents.findOne({
            id: { $ne: docId },
            lawyerId,
            $or: [
                ...(doc.contentHash ? [{ contentHash: doc.contentHash }] : []),
                ...(doc.registryId ? [{ registryId: doc.registryId }] : []),
                { storagePath: doc.storagePath },
            ],
        });

        const QDRANT_URL = process.env.QDRANT_URL || "http://qdrant:6333";

        // 1. Delete vectors from Qdrant associated with the docId
        try {
            console.log(`[DocumentService] Deleting Qdrant vectors for Document ${docId}`);
            await deleteQdrantVectorsForDocument(QDRANT_URL, CASES_COLLECTION, docId);
        } catch (err) {
            console.error(`[DocumentService] Failed to delete Qdrant points for Document ${docId}:`, err);
        }

        // 2. Clear MongoDB collections associated with the docId
        try {
            console.log(`[DocumentService] Deleting MongoDB translations for Document ${docId}`);
            await this.store.translations.deleteMany({ documentId: docId });

            console.log(`[DocumentService] Deleting MongoDB opinions for Document ${docId}`);
            await this.store.oaOpinions.deleteMany({ documentId: docId });

            if (sharedPhysicalFile) {
                console.log(`[DocumentService] Repointing shared fileRegistry entries from ${docId} to ${sharedPhysicalFile.id}`);
                await this.store.fileRegistry.updateMany(
                    { doc_id: docId },
                    {
                        $set: {
                            doc_id: sharedPhysicalFile.id,
                            storage_path: sharedPhysicalFile.storagePath,
                            original_filename: sharedPhysicalFile.filename,
                            rag_namespace: sharedPhysicalFile.workspaceCaseId || sharedPhysicalFile.caseId,
                            rag_status: sharedPhysicalFile.ragStatus || "not_indexed",
                        },
                    },
                );
            } else {
                console.log(`[DocumentService] Deleting MongoDB fileRegistry entries for Document ${docId}`);
                await this.store.fileRegistry.deleteMany({
                    $or: [
                        { doc_id: docId },
                        ...(doc.registryId ? [{ raw_hash: doc.registryId }] : []),
                    ],
                });
            }

            if (this.store.documentTextChunks) {
                console.log(`[DocumentService] Deleting MongoDB text chunks for Document ${docId}`);
                await this.store.documentTextChunks.deleteMany({ docId });
            }
        } catch (err) {
            console.error(`[DocumentService] Failed to clean up DB collections for Document ${docId}:`, err);
        }

        // 3. Delete physical files from disk (doc.storagePath and its cached text files)
        if (doc.storagePath && !sharedPhysicalFile) {
            try {
                console.log(`[DocumentService] Deleting storage file from disk: ${doc.storagePath}`);
                await fs.unlink(doc.storagePath).catch(() => {});

                const defaultTextPath = `${doc.storagePath}.txt`;
                console.log(`[DocumentService] Deleting default text cache: ${defaultTextPath}`);
                await fs.unlink(defaultTextPath).catch(() => {});

                const exactTextPath = `${doc.storagePath}.exact.txt`;
                console.log(`[DocumentService] Deleting exact text cache: ${exactTextPath}`);
                await fs.unlink(exactTextPath).catch(() => {});

                await fs.rm(this.getLayoutCachePath(doc.storagePath), { force: true });
                await fs.rm(`${doc.storagePath}.pages`, { recursive: true, force: true });
            } catch (err) {
                console.error(`[DocumentService] Error deleting storage files for Document ${docId}:`, err);
            }
        }

        // 4. Delete the document record itself
        console.log(`[DocumentService] Deleting document metadata from MongoDB: ${docId}`);
        await this.store.documents.deleteOne({ id: docId });

        return { status: "deleted", physicalFileDeleted: !sharedPhysicalFile };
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

    async getCachedDocumentInfo(
        docId: string,
        parseMode: ParseMode = "default"
    ): Promise<{ filename: string; text: string; parseStatus?: StoredDocument["parseStatus"]; sourceParseMode: ParseMode }> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const { text, sourceParseMode } = await this.readBestAvailableText(doc, parseMode);
        const parseStatus = text ? "completed" : this.getModeStatus(doc, parseMode);

        return { filename: doc.filename, text, parseStatus, sourceParseMode };
    }

    async getDocumentTextPayload(
        docId: string,
        parseMode: ParseMode = "default",
        options?: { allowCatalogPreview?: boolean }
    ): Promise<{
        filename: string;
        text: string;
        parseStatus?: StoredDocument["parseStatus"];
        ready: boolean;
        partial: boolean;
        sourceScope: "catalog" | "full";
        parseMode: ParseMode;
        sourceParseMode: ParseMode;
        extractionAudit?: TranslationSourceExtractionAudit;
        layout?: TranslationLayoutDocument;
    }> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const { text, sourceParseMode } = await this.readBestAvailableText(doc, parseMode);
        if (text) {
            const cachedLayout = sourceParseMode === "exact" ? await this.readLayoutCache(doc.storagePath) : undefined;
            const layout = cachedLayout ? { ...cachedLayout, docId: doc.id, filename: doc.filename } : undefined;
            return {
                filename: doc.filename,
                text,
                parseStatus: "completed",
                ready: true,
                partial: false,
                sourceScope: "full",
                parseMode,
                sourceParseMode,
                ...(sourceParseMode === "exact" && doc.extractionAuditByMode?.exact
                    ? { extractionAudit: doc.extractionAuditByMode.exact }
                    : {}),
                ...(layout ? { layout } : {}),
            };
        }

        // Exact/full callers must never inherit catalog preview state. Catalog OCR is
        // best-effort background work and its timeout must not mask exact extraction.
        if (parseMode === "default" && options?.allowCatalogPreview) {
            const catalogText = await this.readArchivedText(doc.id, "catalog");
            if (hasMeaningfulExtractedText(catalogText)) {
                return {
                    filename: doc.filename,
                    text: catalogText,
                    parseStatus: this.getModeStatus(doc, parseMode),
                    ready: true,
                    partial: true,
                    sourceScope: "catalog",
                    parseMode,
                    sourceParseMode: parseMode,
                };
            }

            if (doc.catalogStatus === "failed") {
                throw new HttpException(
                    {
                        code: "CATALOG_EXTRACTION_FAILED",
                        message: doc.catalogError || "Document catalog extraction failed",
                    },
                    HttpStatus.UNPROCESSABLE_ENTITY
                );
            }
            if (!doc.catalogStatus || doc.catalogStatus === "completed") {
                await this.queueDocumentCatalog(doc.id, true);
            }
            return {
                filename: doc.filename,
                text: "",
                parseStatus: doc.catalogStatus === "processing" ? "processing" : "pending",
                ready: false,
                partial: false,
                sourceScope: "catalog",
                parseMode,
                sourceParseMode: parseMode,
            };
        }

        const modeStatus = this.getModeStatus(doc, parseMode);
        const modeError = this.getModeError(doc, parseMode);

        if (modeStatus === "failed") {
            throw new HttpException(
                {
                    code: "TEXT_EXTRACTION_FAILED",
                    message: modeError || "Document text extraction failed",
                    parseMode
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        if (parseMode === "default") {
            if (this.canWarmupPreviewText(doc.filename)) {
                this.schedulePreviewTextWarmup(doc);
            } else if (modeStatus !== "processing") {
                await this.queueDocumentProcessing(docId, parseMode);
            }
        } else if (modeStatus !== "processing") {
            await this.queueDocumentProcessing(docId, parseMode);
        }

        return {
            filename: doc.filename,
            text: "",
            parseStatus: modeStatus || "pending",
            ready: false,
            partial: false,
            sourceScope: "full",
            parseMode,
            sourceParseMode: parseMode
        };
    }

    async getDocumentText(docId: string, parseMode: ParseMode = "default"): Promise<string> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");

        const { text } = await this.readBestAvailableText(doc, parseMode);
        if (text) return text;

        const modeStatus = this.getModeStatus(doc, parseMode);
        const modeError = this.getModeError(doc, parseMode);

        if (modeStatus === "failed") {
            throw new HttpException(
                {
                    code: "TEXT_EXTRACTION_FAILED",
                    message: modeError || "Document text extraction failed",
                    parseMode
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        if (modeStatus === "pending" || modeStatus === "processing" || !modeStatus) {
            throw new HttpException(
                {
                    code: "TEXT_NOT_READY",
                    message: "Document text is processing",
                    parseMode
                },
                HttpStatus.ACCEPTED
            );
        }

        throw new HttpException(
            {
                code: "TEXT_EXTRACTION_FAILED",
                message: modeError || "Document text cache is missing after completion",
                parseMode
            },
            HttpStatus.UNPROCESSABLE_ENTITY
        );
    }

    /** Returns both filename and parsed text — used by the stream controller for inline injection. */
    async getDocumentInfo(docId: string, parseMode: ParseMode = "default"): Promise<{ filename: string; text: string }> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        const text = await this.getDocumentText(docId, parseMode);
        return { filename: doc.filename, text };
    }

    /** Returns the document record with storagePath for direct file access (e.g. Gemini File API upload). */
    async getDocumentRecord(docId: string): Promise<StoredDocument> {
        const doc = await this.store.documents.findOne({ id: docId });
        if (!doc) throw new NotFoundException("Document not found");
        return doc;
    }

}
