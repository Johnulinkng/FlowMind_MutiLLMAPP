import type {
    JsonPatchOperation,
    TranslationReconciliationReport,
    TranslationLayoutBlock,
    TranslationLayoutBlockKind,
    TranslationLayoutDocument,
    TranslationSegment,
    TranslationSegmentMeta,
    TranslationSourceExtractionAudit,
} from "@flowmind/contracts";
import { resolveTranslationLayoutColumnPlan } from "@flowmind/contracts";
import * as crypto from "node:crypto";
import { chatCompletion, isNonRetryableLLMError, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { getBus } from "../stream/agent-bus";
import { buildTranslationScopeSelectionPrompt, buildTranslationSystemPrompt, type SupportedTranslationLanguage, type TranslationTerminologyEntry, type TranslationTermMap } from "../prompts";
import { buildPatentTranslationStandardGuidance } from "./patent-translation-standards";
import { throwIfExecutionCancelled } from "../stream/cancellation";

export interface DraftSegmentValue {
    target: string;
    status: "translated" | "failed";
    batchId: string;
    updatedAt: string;
}

export interface SegmentedTranslationResult {
    segments: TranslationSegment[];
    draftSegments: Record<string, DraftSegmentValue>;
    draft: string;
    reconciliation: TranslationReconciliationReport;
    layoutDocument?: TranslationLayoutDocument;
}

export type { TranslationReconciliationReport } from "@flowmind/contracts";

export interface SegmentedTranslationOptions {
    scopeInstruction?: string;
    glossary?: TranslationTerminologyEntry[];
    targetLanguage?: string;
    stylePreferences?: string;
    resumeDraftSegments?: Record<string, DraftSegmentValue | Record<string, unknown>>;
    sourceExtractionAudits?: TranslationSourceExtractionAudit[];
    layoutDocument?: TranslationLayoutDocument;
    checkpointPaths?: {
        segments: string;
        draftSegments: string;
        draft: string;
        reconciliation: string;
        layout?: string;
    };
}

interface TranslationBatch {
    batchId: string;
    segmentIds: string[];
    tokenEstimate: number;
    contextWindow: {
        sectionPath: string[];
        prevSummaries: string[];
        nextSummaries: string[];
    };
}

interface SourceBlock {
    text: string;
    pageNumber: number | null;
}

const DEFAULT_MAX_INPUT_TOKENS = Number(process.env.TRANSLATION_MAX_INPUT_TOKENS || 6000);
const DEFAULT_RESERVED_OUTPUT_TOKENS = Number(process.env.TRANSLATION_RESERVED_OUTPUT_TOKENS || 2000);
const configuredTranslationConcurrency = Number(process.env.TRANSLATION_BATCH_CONCURRENCY || 3);
const DEFAULT_CONCURRENCY = Number.isFinite(configuredTranslationConcurrency)
    ? Math.max(1, Math.floor(configuredTranslationConcurrency))
    : 3;
const DEFAULT_MAX_SEGMENTS_PER_BATCH = Number(process.env.TRANSLATION_MAX_SEGMENTS_PER_BATCH || 24);
const DEFAULT_OUTPUT_TOKENS = Number(process.env.TRANSLATION_OUTPUT_TOKENS || 8192);
const DEFAULT_BATCH_OUTPUT_TARGET_TOKENS = Number(process.env.TRANSLATION_BATCH_OUTPUT_TARGET_TOKENS || 900);
const PAGE_BREAK_RE = /<§§FM_PAGE:(\d+)§§>/g;

function healSplitWords(text: string): string {
    if (!text) return "";
    let t = text;
    // Heal language fences like ```markdow\nn, ```mermai\nd, ```tex\nt
    t = t.replace(/(```+|~~~+)\s*markdow\s*n/gi, "$1markdown");
    t = t.replace(/(```+|~~~+)\s*mermai\s*d/gi, "$1mermaid");
    t = t.replace(/(```+|~~~+)\s*tex\s*t/gi, "$1text");
    
    // Also heal bare "markdow\nn" / "mermai\nd" WITHOUT backtick prefix
    // (LLM sometimes outputs just the keyword on a line)
    t = t.replace(/^markdow\s*n\s*$/gim, "markdown");
    t = t.replace(/^mermai\s*d\s*$/gim, "mermaid");
    
    // Heal HTML align attribute like alig\nn="center" or alig\nn
    t = t.replace(/\balig\s*n\b/gi, "align");
    return t;
}

const OCR_WRAPPER_LABELS = new Set([
    "提取正文",
    "正文提取",
    "识别正文",
    "文字提取",
    "extract body text",
    "extracted body text",
    "extracted text",
    "ocr result",
    "ocr text",
]);

function normalizeVisionOcrArtifacts(text: string): string {
    const output: string[] = [];
    let pageMarkerHasNoContent = false;

    for (const rawLine of text.replace(/\r\n/g, "\n").split("\n")) {
        const trimmed = rawLine.trim();
        const canonicalMarker = trimmed.match(/^<§§FM_PAGE:(\d+)§§>$/);
        if (canonicalMarker) {
            const marker = `<§§FM_PAGE:${canonicalMarker[1]}§§>`;
            const lastContent = [...output].reverse().find(line => line.trim());
            if (lastContent !== marker) output.push(marker);
            pageMarkerHasNoContent = true;
            continue;
        }

        const legacyMarker = trimmed.match(/^\[VISION_PAGE:(\d+)\]$/i);
        if (legacyMarker) {
            // Exact paged OCR already owns the real page number. A vision fallback
            // may still label its one-page input as page 1; keep the outer marker.
            if (!pageMarkerHasNoContent) {
                const marker = `<§§FM_PAGE:${legacyMarker[1]}§§>`;
                const lastContent = [...output].reverse().find(line => line.trim());
                if (lastContent !== marker) output.push(marker);
            }
            pageMarkerHasNoContent = true;
            continue;
        }

        const wrapperCandidate = trimmed
            .replace(/^#{1,6}\s*/, "")
            .replace(/^[*_`]+|[*_`:：]+$/g, "")
            .trim()
            .toLocaleLowerCase();
        if (pageMarkerHasNoContent && OCR_WRAPPER_LABELS.has(wrapperCandidate)) {
            continue;
        }

        output.push(rawLine);
        if (trimmed) pageMarkerHasNoContent = false;
    }

    return output.join("\n");
}

function normalizeText(text: string): string {
    let t = normalizeVisionOcrArtifacts(text).trim();
    
    // Heal language fences broken by page markers or OCR newlines
    t = t.replace(/(```|~~~)([a-zA-Z]+)\s*(<§§FM_PAGE:\d+§§>)?\s*([a-zA-Z]+)(?=\s)/gi, (match, fence, p1, pm, p2) => {
        const full = (p1 + p2).toLowerCase();
        if (["mermaid", "markdown", "text", "html", "css", "javascript", "typescript", "json", "python", "java", "cpp", "c", "bash", "shell", "xml", "yaml", "sql"].includes(full)) {
            return pm ? `${fence}${full}\n${pm}` : `${fence}${full}`;
        }
        return match;
    });

    // Heal words split by page breaks (e.g. en<§§FM_PAGE:4§§>d -> end <§§FM_PAGE:4§§>)
    t = t.replace(/\b([a-zA-Z]+)\s*(<§§FM_PAGE:\d+§§>)\s*([a-zA-Z]+)\b/gi, (match, p1, pm, p2) => {
        return `${p1}${p2} ${pm}`;
    });

    // Heal hyphenated words split across page breaks
    t = t.replace(/([a-zA-Z]+)-\s*(<§§FM_PAGE:\d+§§>)\s*([a-zA-Z]+)/gi, "$1$3\n\n$2\n");

    // General split word healing
    t = healSplitWords(t);

    return t;
}

function mergeWrappedListContinuations(segments: TranslationSegment[]): TranslationSegment[] {
    const merged: TranslationSegment[] = [];
    const endsLogicalSentence = (value: string) => /[.!?。！？；;]\s*$/.test(value);

    for (const segment of segments) {
        const previous = merged[merged.length - 1];
        const samePage = (previous?.pageNumber ?? null) === (segment.pageNumber ?? null);
        if (
            previous?.type === "list_item" &&
            segment.type === "paragraph" &&
            samePage &&
            !endsLogicalSentence(previous.source)
        ) {
            previous.source = `${previous.source.trimEnd()} ${segment.source.trimStart()}`;
            continue;
        }
        merged.push({ ...segment });
    }

    return merged.map((segment, order) => ({
        ...segment,
        id: `seg_${String(order + 1).padStart(4, "0")}`,
        order,
    }));
}

function logicalLineSeparator(left: string, right: string): string {
    const leftTail = left.trimEnd().slice(-1);
    const rightHead = right.trimStart().slice(0, 1);
    if (/[㐀-鿿]/.test(leftTail) && /[㐀-鿿]/.test(rightHead)) return "";
    return " ";
}

function isLabelledValueLine(line: string): boolean {
    const length = visualLength(line);
    if (length > 80) return false;
    const colonOffsets = [line.indexOf(":"), line.indexOf("：")].filter(offset => offset >= 0);
    if (colonOffsets.length === 0) return false;
    const firstColonOffset = Math.min(...colonOffsets);
    return firstColonOffset > 0
        && visualLength(line.slice(0, firstColonOffset)) <= 12
        && line.slice(firstColonOffset + 1).trim().length > 0;
}

function endsWithStrongContinuation(value: string): boolean {
    const trimmed = value.trimEnd();
    if (/(?:合并|吞并|兼并)$/u.test(trimmed)) return false;
    return /(?:包括但不|以及|或者|并且|其中|邮箱|电子邮箱|网址|网站|账号|地址|[并以无不及或与为的地得对向由在将可须需若如于])$/u.test(trimmed)
        || /(?:\b(?:and|or|the|of|to|for|with|by|as|in|on|at|from|into|including)|e-?mail|website|address)$/i.test(trimmed);
}

/**
 * Exact page OCR occasionally emits a blank line for a purely visual wrap.
 * At that point the block splitter has already produced two paragraph
 * segments, so repair only the high-confidence unfinished-prose shape. Short
 * layout rows remain separate, as do headings, lists, tables and completed
 * sentences. An adjacent page is allowed because a sentence may span a page.
 */
function mergeWrappedParagraphContinuations(segments: TranslationSegment[]): TranslationSegment[] {
    const merged: TranslationSegment[] = [];

    for (const segment of segments) {
        const previous = merged[merged.length - 1];
        const previousPage = previous?.pageNumber ?? null;
        const currentPage = segment.pageNumber ?? null;
        const samePage = previousPage === currentPage;
        const adjacentPage = typeof previousPage === "number"
            && typeof currentPage === "number"
            && currentPage === previousPage + 1;
        const previousSource = String(previous?.source || "").trim();
        const currentSource = String(segment.source || "").trim();
        const previousIsLongUnfinishedProse = visualLength(previousSource) >= 24
            && !/[.!?。！？；;：:]\s*$/.test(previousSource);
        const currentIsLabelledValue = isLabelledValueLine(currentSource);
        const currentIsCompactStandaloneRow = visualLength(currentSource) <= 24
            && !/[.!?。！？；;]\s*$/.test(currentSource)
            && !/[,，、]\s*$/.test(currentSource);
        const strongContinuation = endsWithStrongContinuation(previousSource);
        const currentLooksLikeAddressContinuation = /(?:邮箱|电子邮箱|e-?mail|网址|网站|website|address)$/i.test(previousSource)
            && /[@/:._-]/.test(currentSource);
        const labelledValueIsContinuation = /(?:包括但不)$/u.test(previousSource);
        const isFencedBlock = /^(?:```|~~~)/.test(previousSource) || /^(?:```|~~~)/.test(currentSource);

        if (
            previous?.type === "paragraph"
            && segment.type === "paragraph"
            && (samePage || (adjacentPage && strongContinuation))
            && !isFencedBlock
            && previousIsLongUnfinishedProse
            && (!currentIsLabelledValue || labelledValueIsContinuation)
            && (!currentIsCompactStandaloneRow || /[:：]\s*$/.test(currentSource) || strongContinuation || currentLooksLikeAddressContinuation)
        ) {
            previous.source = `${previousSource}${logicalLineSeparator(previousSource, currentSource)}${currentSource}`;
            continue;
        }

        merged.push({ ...segment });
    }

    return merged.map((segment, order) => ({
        ...segment,
        id: `seg_${String(order + 1).padStart(4, "0")}`,
        order,
    }));
}

type TrailingOrderedHeading = {
    body: string;
    heading: string;
};

/**
 * OCR occasionally keeps a numbered section title at the end of the preceding
 * physical line. When the next logical block is a bullet, that numbered tail
 * is a structural boundary rather than part of the bullet continuation.
 */
function splitTrailingOrderedHeading(value: string): TrailingOrderedHeading | null {
    const matches = Array.from(value.matchAll(/(?:^|\s)(\d{1,3}[.)、]\s+)/g));
    for (let index = matches.length - 1; index >= 0; index -= 1) {
        const match = matches[index]!;
        const marker = match[1]!;
        const markerOffset = (match.index ?? 0) + match[0].length - marker.length;
        const heading = value.slice(markerOffset).trim();
        const label = heading.slice(marker.length).trim();
        if (!label || Array.from(label).length > 96 || /\n/.test(label)) continue;
        return {
            body: value.slice(0, markerOffset).trim(),
            heading,
        };
    }
    return null;
}

function splitParagraphsBeforeNestedLists(segments: TranslationSegment[]): TranslationSegment[] {
    const expanded: TranslationSegment[] = [];
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index]!;
        const next = segments[index + 1];
        const samePage = (segment.pageNumber ?? null) === (next?.pageNumber ?? null);
        if (segment.type !== "paragraph" || next?.type !== "list_item" || !samePage) {
            expanded.push({ ...segment });
            continue;
        }

        const boundary = splitTrailingOrderedHeading(segment.source);
        if (!boundary) {
            expanded.push({ ...segment });
            continue;
        }

        if (boundary.body) {
            expanded.push({ ...segment, source: boundary.body });
        }
        expanded.push({
            ...segment,
            source: boundary.heading,
            type: "heading",
            headingLevel: 2,
        });
    }
    return expanded;
}

function isHeading(line: string): { yes: boolean; level?: number } {
    const hash = line.match(/^\s*(#{1,6})\s+\S/);
    if (hash) return { yes: true, level: (hash[1] ?? "").length };
    if (/^\s*(?:第[一二三四五六七八九十百千]+[章节条款]|article\s+[ivx0-9a-z]+)/i.test(line)) {
        return { yes: true, level: 2 };
    }
    const visible = line
        .trim()
        .replace(/^\*{1,2}|\*{1,2}$/g, "")
        .trim();
    const compactHeading = visualLength(visible) <= 48 && !/[.!?。！？；;：:]\s*$/.test(visible);
    if (compactHeading && /^(?:[一二三四五六七八九十百千〇零两]+[、．.]|[IVXLCDM]+[、．.])\s*\S/i.test(visible)) {
        return { yes: true, level: 2 };
    }
    if (compactHeading && /^(?:[（(][一二三四五六七八九十百千〇零两]+[）)]|[（(][IVXLCDM]+[）)])\s*\S/i.test(visible)) {
        return { yes: true, level: 3 };
    }
    return { yes: false };
}

function stripMarkdownHeadingMarker(line: string): string {
    const trimmed = line.trimStart();
    let markerLength = 0;
    while (markerLength < trimmed.length && markerLength < 6 && trimmed[markerLength] === "#") {
        markerLength += 1;
    }
    if (markerLength === 0 || markerLength >= trimmed.length || trimmed[markerLength]!.trim() !== "") {
        return line;
    }
    let contentStart = markerLength;
    while (contentStart < trimmed.length && !trimmed[contentStart]!.trim()) {
        contentStart += 1;
    }
    return trimmed.slice(contentStart);
}

function detectListKind(line: string): TranslationSegment["listKind"] | null {
    if (/^\s*[-*+]\s+\S/.test(line)) return "unordered";
    // We intentionally disable ordered list detection for legal/patent translations
    // because claims (e.g. "1. A method...") should stay as part of paragraph blocks
    // to preserve context, and so markdown rendering doesn't strip their numbers.
    return null;
}

function isTableRow(line: string): boolean {
    return /^\s*\|.*\|\s*$/.test(line);
}

function visualLength(value: string): number {
    return Array.from(value.trim()).length;
}

/**
 * Exact OCR uses one newline for both visual blocks and physical word wrapping.
 * Preserve compact neighbouring lines (resume identity/contact rows, dates,
 * organisations and short section labels), while still joining long wrapped
 * prose into one translatable paragraph.
 */
function isCompactLayoutLine(lines: string[], index: number): boolean {
    const line = lines[index]?.trim() || "";
    if (!line) return false;

    const length = visualLength(line);
    const endsProseSentence = /[.!?。！？；;]\s*$/.test(line);
    const endsWrappedClause = /[,，、]\s*$/.test(line);
    const shortLabel = length <= 36 && /[:：]\s*$/.test(line);
    const asciiColon = line.indexOf(":");
    const cjkColon = line.indexOf("：");
    const colonOffsets = [asciiColon, cjkColon].filter(offset => offset >= 0);
    const firstColonOffset = colonOffsets.length > 0 ? Math.min(...colonOffsets) : -1;
    // Resume/contact rows use a short field label (for example "电话:" or
    // "项目描述:"). A colon deep inside patent prose is ordinary sentence
    // content and must not turn a visual soft wrap into a new block.
    const labelledValue = length <= 80
        && firstColonOffset > 0
        && visualLength(line.slice(0, firstColonOffset)) <= 12
        && line.slice(firstColonOffset + 1).trim().length > 0;
    const dateOrIdentifierRow = length <= 40 && /\d/.test(line) && /[-/_.@]/.test(line) && !endsProseSentence;
    const standaloneCompactRow = length <= 24 && !endsProseSentence && !endsWrappedClause;

    // Neighbouring line length is not a layout signal: patent OCR wraps almost
    // every physical line below that threshold and creates artificial blocks.
    return shortLabel || labelledValue || dateOrIdentifierRow || standaloneCompactRow;
}

function splitSourceBlocksByPageMarker(text: string): SourceBlock[] {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const blocks: SourceBlock[] = [];
    let currentPageNumber: number | null = null;
    
    let insideCodeBlock = false;
    let codeBlockFences = "";
    let buffer: string[] = [];

    const flushBuffer = () => {
        if (buffer.length === 0) return;
        const chunk = buffer.join("\n").trim();
        buffer = [];
        if (!chunk) return;
        
        // If the chunk starts with a code block fence, we keep it whole!
        if (chunk.startsWith("```") || chunk.startsWith("~~~")) {
            blocks.push({ text: chunk, pageNumber: currentPageNumber });
        } else {
            const asciiDiagramPattern = /[┌─┐│└┘├┤┬┴┼]/;
            if (asciiDiagramPattern.test(chunk)) {
                blocks.push({ text: chunk, pageNumber: currentPageNumber });
            } else {
                for (const paragraph of chunk.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
                    blocks.push({ text: paragraph, pageNumber: currentPageNumber });
                }
            }
        }
    };

    for (const line of lines) {
        // Check for code block fences
        const fenceMatch = line.match(/^\s*(```+|~~~+)/);
        if (fenceMatch) {
            const fence = fenceMatch[1]!;
            if (!insideCodeBlock) {
                // Flush existing text before starting code block
                flushBuffer();
                insideCodeBlock = true;
                codeBlockFences = fence;
                buffer.push(line);
            } else if (fence.startsWith(codeBlockFences)) {
                // Ending the code block
                buffer.push(line);
                insideCodeBlock = false;
                flushBuffer();
            } else {
                // Different/nested fence inside code block
                buffer.push(line);
            }
            continue;
        }

        if (insideCodeBlock) {
            buffer.push(line);
            continue;
        }

                // Normal text line - check for page break markers
        let cursor = 0;
        while (cursor < line.length) {
            PAGE_BREAK_RE.lastIndex = cursor;
            const match = PAGE_BREAK_RE.exec(line);
            if (!match) break;

            const before = line.slice(cursor, match.index);
            if (before) buffer.push(before);
            flushBuffer();

            const parsed = Number.parseInt(match[1] ?? "", 10);
            currentPageNumber = Number.isFinite(parsed) ? parsed : null;
            cursor = match.index + match[0].length;
        }

        if (cursor < line.length) {
            buffer.push(line.slice(cursor));
        } else if (cursor === 0) {
            buffer.push(line);
        }
    }

    flushBuffer();
    return blocks;
}

function estimateTokens(text: string): number {
    const asciiWords = (text.match(/[A-Za-z0-9]+/g) ?? []).length;
    const cjkChars = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
    const others = Math.max(0, text.length - cjkChars);
    return Math.ceil(asciiWords * 1.3 + cjkChars * 1.05 + others * 0.25);
}

function createSegment(
    source: string,
    order: number,
    type: TranslationSegment["type"],
    extras: Partial<TranslationSegment> = {}
): TranslationSegment {
    const idx = String(order + 1).padStart(4, "0");
    return {
        id: `seg_${idx}`,
        order,
        type,
        source: source.trim(),
        ...extras,
    };
}

export function buildSegments(sourceText: string): TranslationSegment[] {
    let text = normalizeText(sourceText);
    if (!text) return [];

    // Preprocessing to isolate code block fences from paragraphs
    // 1. Isolate prefix: Ensure a newline before any opening or closing fence
    text = text.replace(/([^\n])(\s*```)/g, "$1\n$2");
    // 2. Isolate suffix: Ensure a newline after any fence (language identifier) and following text
    text = text.replace(/(```[a-zA-Z]+)\b[ \t]*([^\n])|(```)[ \t]+([^\n])/g, (match, p1, p2, p3, p4) => {
        if (p1) {
            return `${p1}\n${p2}`;
        } else {
            return `${p3}\n${p4}`;
        }
    });

    const blocks = splitSourceBlocksByPageMarker(text);
    const segments: TranslationSegment[] = [];
    let order = 0;

    // Pre-pass: merge consecutive mermaid-like blocks into single ```mermaid segments.
    // Mermaid lines: graph/flowchart/sequenceDiagram keywords, arrows (-->), subgraph, end, style, etc.
    const MERMAID_LINE_RE = /^\s*(?:mermaid|%%|graph\s+(?:TD|TB|BT|LR|RL)|flowchart\s+(?:TD|TB|BT|LR|RL)|sequenceDiagram|classDiagram|stateDiagram|gantt|pie|erDiagram|subgraph\b|end\b|style\s+[A-Za-z0-9_]|[\w"]+\s*(?:-->|==>|-.->|---)\s*[\w"]|[\w"]+\s*(?:\[|\(\[|\{\{|>|\()).*$/i;
    const mergedBlocks: SourceBlock[] = [];
    let mermaidAccum: SourceBlock[] = [];
    const flushMermaid = () => {
        if (mermaidAccum.length === 0) return;
        // Only treat as mermaid if we have a graph/flowchart/sequence header in the group
        const joined = mermaidAccum.map(b => b.text).join("\n");
        const hasGraphHeader = /^\s*(?:graph\s+(?:TD|TB|BT|LR|RL)|flowchart\s+(?:TD|TB|BT|LR|RL)|sequenceDiagram|classDiagram|stateDiagram)/m.test(joined);
        if (hasGraphHeader && mermaidAccum.length >= 2) {
            mergedBlocks.push({ text: "```mermaid\n" + joined + "\n```", pageNumber: mermaidAccum[0]!.pageNumber });
        } else {
            mergedBlocks.push(...mermaidAccum);
        }
        mermaidAccum = [];
    };
    for (const block of blocks) {
        const lines = block.text.split("\n").map(l => l.trim()).filter(Boolean);
        const isMermaidLike = lines.length > 0 && lines.every(l => MERMAID_LINE_RE.test(l));
        if (isMermaidLike) {
            mermaidAccum.push(block);
        } else {
            flushMermaid();
            mergedBlocks.push(block);
        }
    }
    flushMermaid();

    for (const block of mergedBlocks) {
        let blockText = block.text;

        if (blockText.startsWith("```") || blockText.startsWith("~~~")) {
            segments.push(createSegment(blockText, order++, "paragraph", { pageNumber: block.pageNumber ?? undefined }));
            continue;
        }

        const asciiDiagramPattern = /[┌─┐│└┘├┤┬┴┼]/;
        // Only wrap true ASCII flowcharts in code blocks — but NOT style lines (they may be mermaid)
        if (asciiDiagramPattern.test(blockText)) {
            segments.push(createSegment(`\`\`\`text\n${blockText}\n\`\`\``, order++, "paragraph", { pageNumber: block.pageNumber ?? undefined }));
            continue;
        }

        let currentParagraphText = "";
        const flush = () => {
            if (currentParagraphText.length > 0) {
                segments.push(createSegment(currentParagraphText, order++, "paragraph", { pageNumber: block.pageNumber ?? undefined }));
                currentParagraphText = "";
            }
        };

        const lines = blockText.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0) continue;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            
            if (isTableRow(line)) {
                flush();
                segments.push(createSegment(line, order++, "table_row", {
                    tableRowIndex: i,
                    pageNumber: block.pageNumber ?? undefined,
                }));
                continue;
            }

            const heading = isHeading(line);
            if (heading.yes) {
                flush();
                segments.push(createSegment(stripMarkdownHeadingMarker(line), order++, "heading", {
                    headingLevel: heading.level,
                    pageNumber: block.pageNumber ?? undefined,
                }));
                continue;
            }

            const listKind = detectListKind(line);
            if (listKind) {
                flush();
                segments.push(createSegment(line, order++, "list_item", {
                    listKind,
                    pageNumber: block.pageNumber ?? undefined,
                }));
                continue;
            }

            if (isCompactLayoutLine(lines, i)) {
                flush();
                segments.push(createSegment(line, order++, "paragraph", {
                    pageNumber: block.pageNumber ?? undefined,
                }));
                continue;
            }

            if (currentParagraphText.length > 0) {
                currentParagraphText += ` ${line}`;
            } else {
                currentParagraphText = line;
            }
        }
        flush();
    }

    return mergeWrappedParagraphContinuations(
        mergeWrappedListContinuations(splitParagraphsBeforeNestedLists(segments))
    );
}

function segmentTypeForLayoutKind(kind: TranslationLayoutBlockKind): TranslationSegment["type"] {
    if (kind === "title" || kind === "heading") return "heading";
    if (kind === "list") return "list_item";
    if (kind === "table") return "table_row";
    return "paragraph";
}

function layoutBlockUsesParagraphFlow(block: TranslationLayoutBlock): boolean {
    return (block.kind === "paragraph" || block.kind === "other")
        && block.translate
        && Boolean(block.text.trim());
}

function layoutTextStyleMatches(left: TranslationLayoutBlock, right: TranslationLayoutBlock): boolean {
    const leftStyle = left.style || {};
    const rightStyle = right.style || {};
    return left.rotation === right.rotation
        && Boolean(leftStyle.bold) === Boolean(rightStyle.bold)
        && Boolean(leftStyle.italic) === Boolean(rightStyle.italic)
        && (leftStyle.fontScale || "md") === (rightStyle.fontScale || "md")
        && (leftStyle.align || "left") === (rightStyle.align || "left");
}

function isPatentParagraphStart(value: string): boolean {
    return /^[\[【]\s*\d{3,5}\s*[\]】]/u.test(value.trimStart());
}

function isSinglePhysicalLayoutLine(block: TranslationLayoutBlock): boolean {
    const height = block.box2d[2] - block.box2d[0];
    const width = block.box2d[3] - block.box2d[1];
    return block.text.trim().split("\n").filter(Boolean).length === 1
        && height <= 55
        && width >= 180;
}

function shouldMergeWrappedLayoutParagraph(
    previous: TranslationLayoutBlock,
    current: TranslationLayoutBlock,
): boolean {
    if (!layoutBlockUsesParagraphFlow(previous) || !layoutBlockUsesParagraphFlow(current)) return false;
    if (!layoutTextStyleMatches(previous, current) || isPatentParagraphStart(current.text)) return false;

    const previousWidth = previous.box2d[3] - previous.box2d[1];
    const currentWidth = current.box2d[3] - current.box2d[1];
    const horizontalOverlap = Math.max(
        0,
        Math.min(previous.box2d[3], current.box2d[3]) - Math.max(previous.box2d[1], current.box2d[1]),
    );
    const overlapRatio = horizontalOverlap / Math.max(1, Math.min(previousWidth, currentWidth));
    const verticalGap = current.box2d[0] - previous.box2d[2];
    const closeInReadingFlow = verticalGap >= -8 && verticalGap <= 32 && overlapRatio >= 0.65;
    if (!closeInReadingFlow || !isSinglePhysicalLayoutLine(current)) return false;

    // Patent specification paragraphs have an explicit semantic boundary. Once
    // a numbered paragraph begins, keep joining its OCR line boxes until the
    // next numbered paragraph instead of treating punctuation as a visual break.
    if (isPatentParagraphStart(previous.text)) return true;

    const previousText = previous.text.trim();
    const currentText = current.text.trim();
    const previousIsPhysicalLine = isSinglePhysicalLayoutLine(previous);
    const unfinishedProse = !/[.!?。！？；;：:]\s*$/u.test(previousText)
        || endsWithStrongContinuation(previousText);
    return previousIsPhysicalLine
        && unfinishedProse
        && (visualLength(previousText) >= 18 || visualLength(currentText) >= 18);
}

function mergeWrappedLayoutParagraphBlocks(blocks: TranslationLayoutBlock[]): TranslationLayoutBlock[] {
    const merged: TranslationLayoutBlock[] = [];
    for (const block of blocks) {
        const previous = merged[merged.length - 1];
        if (previous && shouldMergeWrappedLayoutParagraph(previous, block)) {
            previous.text = `${previous.text.trimEnd()}${logicalLineSeparator(previous.text, block.text)}${block.text.trimStart()}`;
            previous.box2d = [
                Math.min(previous.box2d[0], block.box2d[0]),
                Math.min(previous.box2d[1], block.box2d[1]),
                Math.max(previous.box2d[2], block.box2d[2]),
                Math.max(previous.box2d[3], block.box2d[3]),
            ];
            continue;
        }
        merged.push({ ...block, box2d: [...block.box2d] });
    }
    return merged;
}

export function buildSegmentsFromLayout(
    document: TranslationLayoutDocument,
): { segments: TranslationSegment[]; layoutDocument: TranslationLayoutDocument } {
    const segments: TranslationSegment[] = [];
    const pages = document.pages
        .slice()
        .sort((left, right) => left.pageNumber - right.pageNumber)
        .map(page => ({
            ...page,
            blocks: mergeWrappedLayoutParagraphBlocks(
                resolveTranslationLayoutColumnPlan(page.blocks).orderedBlocks,
            )
                .map(block => {
                    if (!block.translate || !block.text.trim()) return { ...block, segmentId: undefined };
                    const type = segmentTypeForLayoutKind(block.kind);
                    const segment = createSegment(block.text, segments.length, type, {
                        pageNumber: page.pageNumber,
                        ...(type === "heading" ? { headingLevel: block.kind === "title" ? 1 : 2 } : {}),
                        ...(type === "list_item" ? { listKind: "unordered" as const } : {}),
                        ...(type === "table_row" ? { tableRowIndex: block.readingOrder } : {}),
                        layoutBlockId: block.id,
                        layoutKind: block.kind,
                        box2d: block.box2d,
                        rotation: block.rotation,
                        layoutStyle: block.style,
                    });
                    segments.push(segment);
                    return { ...block, segmentId: segment.id };
                }),
        }));
    return {
        segments,
        layoutDocument: { ...document, pages },
    };
}

function truncateForSummary(text: string, max = 72): string {
    const t = text.replace(/\s+/g, " ").trim();
    if (t.length <= max) return t;
    return `${t.slice(0, max - 3)}...`;
}

function buildSectionPath(segments: TranslationSegment[], start: number): string[] {
    return segments
        .slice(0, start)
        .filter(segment => segment.type === "heading")
        .slice(-3)
        .map(segment => truncateForSummary(segment.source, 96));
}

export function buildBatches(
    segments: TranslationSegment[],
    maxInputTokens = DEFAULT_MAX_INPUT_TOKENS,
    reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS,
    maxSegmentsPerBatch = DEFAULT_MAX_SEGMENTS_PER_BATCH,
    maxEstimatedOutputTokens = DEFAULT_BATCH_OUTPUT_TARGET_TOKENS,
): TranslationBatch[] {
    const budget = Math.max(500, maxInputTokens - reservedOutputTokens);
    const segmentLimit = Math.max(1, maxSegmentsPerBatch);
    const outputBudget = Math.max(256, maxEstimatedOutputTokens);
    const batches: TranslationBatch[] = [];

    let cursor = 0;
    let batchNum = 1;
    while (cursor < segments.length) {
        const start = cursor;
        let tokenSum = 0;
        let sourceTokenSum = 0;
        const ids: string[] = [];

        while (cursor < segments.length) {
            const seg = segments[cursor]!;
            const sourceTokens = estimateTokens(seg.source);
            const next = sourceTokens + 48;
            const projectedOutputTokens = Math.ceil(
                (sourceTokenSum + sourceTokens) * 1.8 + (ids.length + 1) * 64
            );
            if (ids.length >= segmentLimit) break;
            if (ids.length > 0 && tokenSum + next > budget) break;
            if (ids.length > 0 && projectedOutputTokens > outputBudget) break;
            ids.push(seg.id);
            tokenSum += next;
            sourceTokenSum += sourceTokens;
            cursor += 1;
        }

        if (ids.length === 0) {
            ids.push(segments[cursor]!.id);
            tokenSum = estimateTokens(segments[cursor]!.source) + 48;
            cursor += 1;
        }

        const prevSummaries = segments.slice(Math.max(0, start - 2), start).map((s) => truncateForSummary(s.source));
        const nextSummaries = segments.slice(cursor, Math.min(segments.length, cursor + 2)).map((s) => truncateForSummary(s.source));
        batches.push({
            batchId: `batch_${String(batchNum).padStart(3, "0")}`,
            segmentIds: ids,
            tokenEstimate: tokenSum,
            contextWindow: {
                sectionPath: buildSectionPath(segments, start),
                prevSummaries,
                nextSummaries,
            },
        });
        batchNum += 1;
    }

    return batches;
}

function extractFirstCompleteJsonObject(value: string): string {
    const first = value.indexOf("{");
    if (first < 0) return value;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = first; index < value.length; index += 1) {
        const character = value[index]!;
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (character === "\\") {
                escaped = true;
            } else if (character === "\"") {
                inString = false;
            }
            continue;
        }
        if (character === "\"") {
            inString = true;
        } else if (character === "{") {
            depth += 1;
        } else if (character === "}") {
            depth -= 1;
            if (depth === 0) return value.slice(first, index + 1);
        }
    }
    return value.slice(first);
}

export function stableJsonParse(raw: string): any {
    const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const candidate = extractFirstCompleteJsonObject(stripped);

    try {
        return JSON.parse(candidate);
    } catch {
        // Phase 1: escape unescaped control characters inside JSON strings
        let escaped = "";
        let inString = false;
        let backslash = false;
        for (const ch of candidate) {
            if (backslash) {
                escaped += ch;
                backslash = false;
                continue;
            }
            if (ch === "\\") {
                escaped += ch;
                backslash = true;
                continue;
            }
            if (ch === "\"") {
                inString = !inString;
                escaped += ch;
                continue;
            }
            if (inString && ch < " ") {
                if (ch === "\n") escaped += "\\n";
                else if (ch === "\r") escaped += "\\r";
                else if (ch === "\t") escaped += "\\t";
                continue;
            }
            escaped += ch;
        }

        try {
            return JSON.parse(escaped);
        } catch {
            // Phase 2: attempt to repair truncated JSON by closing open strings/brackets
            let repaired = escaped;
            if (inString) repaired += '"';
            // Count open brackets and close them
            let openBraces = 0;
            let openBrackets = 0;
            let inStr = false;
            let esc = false;
            for (const c of repaired) {
                if (esc) { esc = false; continue; }
                if (c === '\\') { esc = true; continue; }
                if (c === '"') { inStr = !inStr; continue; }
                if (inStr) continue;
                if (c === '{') openBraces++;
                else if (c === '}') openBraces--;
                else if (c === '[') openBrackets++;
                else if (c === ']') openBrackets--;
            }
            for (let i = 0; i < openBrackets; i++) repaired += ']';
            for (let i = 0; i < openBraces; i++) repaired += '}';

            try {
                return JSON.parse(repaired);
            } catch (finalErr: any) {
                console.error(`[stableJsonParse] All parse attempts failed. Raw length=${raw.length}, last error: ${finalErr?.message}`);
                console.error(`[stableJsonParse] Raw tail: ${raw.substring(raw.length - 200)}`);
                throw new Error(`JSON parse failed after repair attempts: ${finalErr?.message}`);
            }
        }
    }
}

function batchPromptPayload(batchSegments: TranslationSegment[], batch: TranslationBatch) {
    const translationsShape = Object.fromEntries(batch.segmentIds.map((id) => [id, "..."]));
    return {
        task: "Translate each segment into target language while preserving one-to-one alignment.",
        currentBatch: {
            batchId: batch.batchId,
            segmentCount: batchSegments.length,
            segmentIds: batch.segmentIds,
        },
        sectionPath: batch.contextWindow.sectionPath,
        previousContext: batch.contextWindow.prevSummaries,
        nextContext: batch.contextWindow.nextSummaries,
        segments: batchSegments.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type,
            source: s.source,
            headingLevel: s.headingLevel,
            listKind: s.listKind,
            tableRowIndex: s.tableRowIndex,
        })),
        outputSchema: { translations: translationsShape },
    };
}

function normalizeTargetLanguage(value: unknown): SupportedTranslationLanguage | undefined {
    if (typeof value !== "string") return undefined;
    const lower = value.trim().toLowerCase();
    if (lower === "zh" || lower === "chinese" || lower.includes("中文") || lower === "cn") {
        return "zh";
    }
    if (lower === "en" || lower === "english" || lower.includes("英文") || lower.includes("英语") || lower === "us" || lower === "uk") {
        return "en";
    }
    if (lower === "ja" || lower === "jp" || lower === "japanese" || lower.includes("日文") || lower.includes("日语") || lower.includes("日本語")) {
        return "ja";
    }
    if (lower === "ko" || lower === "kr" || lower === "korean" || lower.includes("韩文") || lower.includes("韩语") || lower.includes("한국어")) {
        return "ko";
    }
    return undefined;
}

// Detect bare mermaid diagram text (no ``` fences) and wrap it.
function wrapBareMermaid(text: string): string {
    const trimmed = text.trim();
    // Pattern 1: starts with "mermaid\ngraph TD" — strip the keyword and wrap
    const mermaidKeywordRe = /^mermaid\s*\n(\s*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|gantt|pie|erDiagram)\b[\s\S]*)$/i;
    const kwMatch = trimmed.match(mermaidKeywordRe);
    if (kwMatch) {
        return "```mermaid\n" + kwMatch[1]!.trim() + "\n```";
    }
    // Pattern 2: starts directly with "graph TD" / "flowchart LR" etc
    const directGraphRe = /^\s*(?:graph|flowchart)\s+(?:TD|TB|BT|LR|RL)\b/i;
    const directDiagramRe = /^\s*(?:sequenceDiagram|classDiagram|stateDiagram|gantt|pie|erDiagram)\b/i;
    if (directGraphRe.test(trimmed) || directDiagramRe.test(trimmed)) {
        // Check it has diagram-like content (arrows, subgraph, style, brackets)
        if (/(?:-->|==>|-.->|subgraph|\[[^\]]+\]|style\s+[A-Z])/i.test(trimmed)) {
            return "```mermaid\n" + trimmed + "\n```";
        }
    }
    return text;
}

function cleanTranslationOutput(text: string): string {
    let cleaned = text.trim();
    
    // If it's already a proper ```mermaid block, preserve it
    if (cleaned.toLowerCase().startsWith("```mermaid")) {
        return healSplitWords(cleaned).trim();
    }
    
    // Strip leading ```[language] (e.g. ```markdown, ```tex, ```)
    cleaned = cleaned.replace(/^```+[a-zA-Z0-9_-]*[ \t]*\r?\n?/i, "");
    cleaned = cleaned.replace(/\r?\n?```+[ \t]*$/i, "");
    
    // In case the LLM wrapped it multiple times, do it again
    cleaned = cleaned.replace(/^```+[a-zA-Z0-9_-]*[ \t]*\r?\n?/i, "");
    cleaned = cleaned.replace(/\r?\n?```+[ \t]*$/i, "");
    
    // Strip bare language keyword at start ("markdown\n...", "tex\n...", etc)
    cleaned = cleaned.replace(/^(?:markdown|md|text|txt|html|xml|tex)[ \t]*\r?\n/i, "");
    // Also handle split keyword like "markdow\nn" -> already healed below
    
    cleaned = healSplitWords(cleaned);
    // After healing, strip the keyword again in case it was healed from a split
    cleaned = cleaned.replace(/^(?:markdown|md|text|txt|html|xml|tex)[ \t]*\r?\n/i, "");
    
    // Finally: detect bare mermaid diagrams and wrap them in fences
    cleaned = wrapBareMermaid(cleaned);
    
    return cleaned.trim();
}

function fencedCodeMatch(text: string): { fence: string; language: string; body: string } | null {
    const trimmed = text.trim();
    const match = trimmed.match(/^(```+|~~~+)([A-Za-z0-9_-]*)[^\n]*\n([\s\S]*?)\n\1\s*$/);
    if (!match) return null;
    return {
        fence: match[1]!,
        language: match[2] || "",
        body: match[3] || "",
    };
}

function normalizeCodeBlockTranslation(source: string, target: string): string {
    const sourceFence = fencedCodeMatch(source);
    if (!sourceFence) return target.trim();

    let cleaned = target.trim();
    const outerMarkdown = cleaned.match(/^```(?:markdown|md|text)\s*\n([\s\S]*?)\n```\s*$/i);
    if (outerMarkdown?.[1]?.trim().startsWith("```")) {
        cleaned = outerMarkdown[1].trim();
    }

    const translatedFence = fencedCodeMatch(cleaned);
    if (translatedFence) {
        const language = translatedFence.language || sourceFence.language;
        return `${sourceFence.fence}${language}\n${translatedFence.body.trim()}\n${sourceFence.fence}`;
    }

    let body = cleaned
        .replace(/^```[A-Za-z0-9_-]*\s*\n?/i, "")
        .replace(/\n?```\s*$/i, "")
        .trim();

    if (sourceFence.language && body.toLowerCase().startsWith(`${sourceFence.language.toLowerCase()}\n`)) {
        body = body.slice(sourceFence.language.length).trim();
    }

    return `${sourceFence.fence}${sourceFence.language}\n${body}\n${sourceFence.fence}`;
}

function cleanTranslatedSegment(source: string, target: string): string {
    if (source.includes("`") || source.includes("~")) {
        return healSplitWords(target).trim();
    }
    return fencedCodeMatch(source)
        ? normalizeCodeBlockTranslation(source, target)
        : cleanTranslationOutput(target);
}

function detectTextLanguage(text: string): SupportedTranslationLanguage {
    const japaneseKana = (text.match(/[\u3040-\u30ff]/g) ?? []).length;
    const korean = (text.match(/[\uac00-\ud7af]/g) ?? []).length;
    const han = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
    const ascii = (text.match(/[A-Za-z]/g) ?? []).length;
    if (korean > 0 && korean >= japaneseKana && korean >= han * 0.35) return "ko";
    if (japaneseKana > 0 && japaneseKana >= korean) return "ja";
    if (han > ascii) return "zh";
    return "en";
}

function detectTargetLanguage(sourceText: string): SupportedTranslationLanguage {
    return detectTextLanguage(sourceText) === "zh" ? "en" : "zh";
}

function comparableText(text: string): string {
    return String(text || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/[#>*_`~\[\]()[\]{}|\\:;,.，。！？!?、\s-]+/g, "")
        .toLowerCase();
}

export function isLanguageNeutralIdentifierText(text: string): boolean {
    const value = String(text || "").trim();
    if (!value || !/\d/.test(value)) return false;
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(value)) return false;

    const tokens = value.match(/[A-Za-z0-9]+/g) ?? [];
    if (tokens.length === 0) return false;

    // Diagram labels and media/file identifiers often contain OCR-confused
    // letters (for example C0001A04.MXF or "Ed="). They are still
    // language-neutral when every longer token carries a numeric identifier
    // and the remaining alphabetic labels are short technical abbreviations.
    const hasNaturalLanguageWord = tokens.some(token => {
        if (/\d/.test(token)) return false;
        const letters = token.replace(/[^A-Za-z]/g, "");
        if (letters.length >= 4) return true;
        if (/[a-z]/.test(letters) && letters.length >= 3) return true;
        return false;
    });
    if (hasNaturalLanguageWord) return false;

    const hasLowercaseOcrFragments = tokens.some(token => /[a-z]/.test(token));
    if (hasLowercaseOcrFragments && !/[=._/\\-]/.test(value)) return false;

    return tokens.some(token => /\d/.test(token));
}

function looksCopiedFromSource(source: string, target: string, targetLanguage: SupportedTranslationLanguage): boolean {
    if (source.includes("PAGE_OCR_FAILED") || source.includes("[PAGE OCR FAILED]")) return false;

    if (source.trim().startsWith("```") || source.trim().startsWith("~~~")) {
        return false;
    }

    // Patent numbers, priority data and IPC codes are language-neutral. A
    // faithful translation must preserve them verbatim rather than retrying
    // until the model invents a textual difference.
    if (isLanguageNeutralIdentifierText(source)) return false;

    const sourceLanguage = detectTextLanguage(source);
    if (sourceLanguage === targetLanguage) return false;

    // Skip checking if source text contains no alphabetic or CJK characters
    if (!/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7afA-Za-z]/.test(source)) {
        return false;
    }

    const sourceText = comparableText(source);
    const targetText = comparableText(target);
    if (sourceText.length < 16 || targetText.length < 16) return false;

    return sourceText === targetText;
}

export function initializeTranslationDraftSegments(
    segments: TranslationSegment[],
    resumeDraftSegments: Record<string, DraftSegmentValue | Record<string, unknown>>,
    targetLanguage: SupportedTranslationLanguage,
): {
    draftSegments: Record<string, DraftSegmentValue>;
    outputOccurrences: string[];
    passThroughSegmentIds: string[];
} {
    const draftSegments: Record<string, DraftSegmentValue> = {};
    const outputOccurrences: string[] = [];
    const passThroughSegmentIds: string[] = [];

    for (const segment of segments) {
        const candidate = resumeDraftSegments[segment.id] as any;
        const target = typeof candidate?.target === "string" ? candidate.target.trim() : "";
        if (target && !looksCopiedFromSource(segment.source, target, targetLanguage)) {
            draftSegments[segment.id] = {
                target,
                status: "translated",
                batchId: String(candidate?.batchId || "resumed"),
                updatedAt: String(candidate?.updatedAt || new Date().toISOString()),
            };
            outputOccurrences.push(segment.id);
            continue;
        }

        if (!isLanguageNeutralIdentifierText(segment.source)) continue;
        draftSegments[segment.id] = {
            target: segment.source,
            status: "translated",
            batchId: "language_neutral_passthrough",
            updatedAt: new Date().toISOString(),
        };
        outputOccurrences.push(segment.id);
        passThroughSegmentIds.push(segment.id);
    }

    return { draftSegments, outputOccurrences, passThroughSegmentIds };
}

export function shouldDeferUnchangedTranslation(
    source: string,
    target: string,
    targetLanguage: SupportedTranslationLanguage,
    allowAfterExhaustiveRecovery = false,
): boolean {
    return !allowAfterExhaustiveRecovery && looksCopiedFromSource(source, target, targetLanguage);
}

function normalizeGlossaryEntry(entry: TranslationTerminologyEntry): TranslationTerminologyEntry | null {
    const terms = {
        zh: String(entry?.terms?.zh ?? entry?.zh ?? "").trim(),
        en: String(entry?.terms?.en ?? entry?.en ?? "").trim(),
        ja: String(entry?.terms?.ja ?? entry?.ja ?? "").trim(),
        ko: String(entry?.terms?.ko ?? entry?.ko ?? "").trim(),
    } satisfies TranslationTermMap;
    const cleanedTerms = Object.fromEntries(Object.entries(terms).filter(([, value]) => value)) as TranslationTermMap;
    if (Object.values(cleanedTerms).filter(Boolean).length < 2) return null;
    return {
        terms: cleanedTerms,
        zh: cleanedTerms.zh,
        en: cleanedTerms.en,
        ja: cleanedTerms.ja,
        ko: cleanedTerms.ko,
        ...(entry.domain ? { domain: String(entry.domain).trim() } : {}),
        ...(entry.source ? { source: String(entry.source).trim() } : {}),
        ...(entry.sourceLanguage ? { sourceLanguage: entry.sourceLanguage } : {}),
        ...(entry.targetLanguage ? { targetLanguage: entry.targetLanguage } : {}),
        ...(entry.projectId ? { projectId: String(entry.projectId).trim() } : {}),
        ...(entry.patentFamilyId ? { patentFamilyId: String(entry.patentFamilyId).trim() } : {}),
        ...(typeof entry.confidence === "number" ? { confidence: entry.confidence } : {}),
        ...(entry.confirmationLevel ? { confirmationLevel: String(entry.confirmationLevel).trim() } : {}),
        ...(typeof entry.version === "number" ? { version: entry.version } : {}),
        ...(typeof entry.isPreferred === "boolean" ? { isPreferred: entry.isPreferred } : {}),
        ...(entry.updatedAt ? { updatedAt: String(entry.updatedAt).trim() } : {}),
    };
}

export function translationProgressPercent(done: number, total: number): number {
    if (total <= 0) return 100;
    if (done >= total) return 100;
    return Math.min(99, Math.max(0, Math.floor((Math.max(0, done) / total) * 100)));
}

function glossarySourceTerm(entry: TranslationTerminologyEntry, sourceLanguage: SupportedTranslationLanguage): string {
    return String(entry.terms?.[sourceLanguage] ?? entry[sourceLanguage] ?? "").trim();
}

function glossaryTargetTerm(entry: TranslationTerminologyEntry, targetLanguage: SupportedTranslationLanguage): string {
    return String(entry.terms?.[targetLanguage] ?? entry[targetLanguage] ?? "").trim();
}

function sourceContainsTerm(sourceText: string, term: string): boolean {
    if (!term) return false;
    if (!/[A-Za-z0-9]/.test(term)) return sourceText.includes(term);

    const lowerSource = sourceText.toLowerCase();
    const lowerTerm = term.toLowerCase();
    let cursor = 0;
    while (cursor < lowerSource.length) {
        const index = lowerSource.indexOf(lowerTerm, cursor);
        if (index < 0) return false;
        const before = index > 0 ? sourceText[index - 1] : "";
        const after = index + term.length < sourceText.length ? sourceText[index + term.length] : "";
        if (!/[A-Za-z0-9]/.test(before || "") && !/[A-Za-z0-9]/.test(after || "")) return true;
        cursor = index + 1;
    }
    return false;
}

function terminologyPriority(entry: TranslationTerminologyEntry): number {
    const confirmation = String(entry.confirmationLevel || "").toLowerCase();
    const confirmationScore = confirmation === "confirmed" ? 400 : confirmation === "suggested" ? 200 : confirmation === "unreviewed" ? 100 : 0;
    const preferredScore = entry.isPreferred === true ? 80 : entry.isPreferred === false ? -200 : 0;
    const sourceScore = String(entry.source || "").toLowerCase().includes("edit") ? 40 : 0;
    const confidenceScore = Math.round(Math.max(0, Math.min(1, Number(entry.confidence || 0))) * 20);
    const versionScore = Math.min(20, Math.max(0, Number(entry.version || 0)));
    return confirmationScore + preferredScore + sourceScore + confidenceScore + versionScore;
}

export function selectGlossaryForBatch(
    batchSegments: TranslationSegment[],
    targetLanguage: SupportedTranslationLanguage,
    glossary: TranslationTerminologyEntry[] = []
): { text: string; selected: Array<{ source: string; target: string; priority: number; confirmationLevel?: string; origin?: string }> } {
    const sourceText = batchSegments.map((segment) => segment.source).join("\n");
    const sourceLanguage = detectTextLanguage(sourceText);
    const seen = new Set<string>();
    const seenSource = new Set<string>();
    const rows: string[] = [];
    const selected: Array<{ source: string; target: string; priority: number; confirmationLevel?: string; origin?: string }> = [];

    const ranked = glossary
        .map(normalizeGlossaryEntry)
        .filter((entry): entry is TranslationTerminologyEntry => Boolean(entry))
        .sort((left, right) => terminologyPriority(right) - terminologyPriority(left));

    for (const entry of ranked) {

        const sourceTerm = glossarySourceTerm(entry, sourceLanguage);
        const targetTerm = glossaryTargetTerm(entry, targetLanguage);
        if (!sourceTerm || !targetTerm || sourceTerm === targetTerm) continue;
        if (!sourceContainsTerm(sourceText, sourceTerm)) continue;
        const sourceKey = sourceTerm.toLocaleLowerCase();
        if (seenSource.has(sourceKey)) continue;

        const key = `${sourceTerm}\u0000${targetTerm}`;
        if (seen.has(key)) continue;
        seen.add(key);
        seenSource.add(sourceKey);

        const priority = terminologyPriority(entry);
        const meta = [entry.domain, entry.source, entry.confirmationLevel ? `confirmation=${entry.confirmationLevel}` : "", `priority=${priority}`].filter(Boolean).join(", ");
        rows.push(`- ${sourceTerm} => ${targetTerm}${meta ? ` (${meta})` : ""}`);
        selected.push({
            source: sourceTerm,
            target: targetTerm,
            priority,
            ...(entry.confirmationLevel ? { confirmationLevel: entry.confirmationLevel } : {}),
            ...(entry.source ? { origin: entry.source } : {}),
        });
        if (rows.length >= 80) break;
    }

    return { text: rows.join("\n"), selected };
}

interface TranslationScopeRange {
    id: string;
    startIndex: number;
    endIndex: number;
}

const TRANSLATION_SCOPE_RANGE_SIZE = 32;

export function scopeSelectionPayload(segments: TranslationSegment[], scopeInstruction: string) {
    const ranges: Array<TranslationScopeRange & Record<string, unknown>> = [];
    for (let startIndex = 0; startIndex < segments.length; startIndex += TRANSLATION_SCOPE_RANGE_SIZE) {
        const endIndex = Math.min(segments.length, startIndex + TRANSLATION_SCOPE_RANGE_SIZE);
        const group = segments.slice(startIndex, endIndex);
        const headings = group
            .filter(segment => segment.type === "heading")
            .slice(0, 4)
            .map(segment => truncateForSummary(segment.source, 96));
        const samples = [group[0], group[Math.floor(group.length / 2)], group[group.length - 1]]
            .filter((segment, index, values): segment is TranslationSegment => Boolean(segment) && values.indexOf(segment) === index)
            .map(segment => truncateForSummary(segment.source, 120));
        ranges.push({
            id: `range_${String(ranges.length + 1).padStart(3, "0")}`,
            startIndex,
            endIndex,
            startSegmentId: group[0]?.id,
            endSegmentId: group[group.length - 1]?.id,
            pageStart: group.find(segment => typeof segment.pageNumber === "number")?.pageNumber,
            pageEnd: group.slice().reverse().find(segment => typeof segment.pageNumber === "number")?.pageNumber,
            headings,
            samples,
        });
    }
    return {
        userRequest: scopeInstruction,
        ranges: ranges.map(({ startIndex: _startIndex, endIndex: _endIndex, ...range }) => range),
    };
}

function buildScopeRanges(segments: TranslationSegment[]): TranslationScopeRange[] {
    const ranges: TranslationScopeRange[] = [];
    for (let startIndex = 0; startIndex < segments.length; startIndex += TRANSLATION_SCOPE_RANGE_SIZE) {
        ranges.push({
            id: `range_${String(ranges.length + 1).padStart(3, "0")}`,
            startIndex,
            endIndex: Math.min(segments.length, startIndex + TRANSLATION_SCOPE_RANGE_SIZE),
        });
    }
    return ranges;
}

function normalizeSelectedSegments(
    segments: TranslationSegment[],
    selectedRangeIds: unknown
): TranslationSegment[] | null {
    if (!Array.isArray(selectedRangeIds)) return null;

    const requested = new Set(
        selectedRangeIds
            .map((id) => (typeof id === "string" ? id.trim() : ""))
            .filter(Boolean)
    );
    if (requested.size === 0) return null;

    const selectedIndexes = new Set<number>();
    for (const range of buildScopeRanges(segments)) {
        if (!requested.has(range.id)) continue;
        for (let index = range.startIndex; index < range.endIndex; index += 1) selectedIndexes.add(index);
    }
    const selected = segments.filter((_segment, index) => selectedIndexes.has(index));
    if (selected.length === 0 || selected.length === segments.length) return null;
    return selected;
}

async function selectSegmentsForTranslation(
    segments: TranslationSegment[],
    scopeInstruction?: string
): Promise<TranslationSegment[]> {
    const instruction = String(scopeInstruction || "").trim();
    if (!instruction || segments.length <= 1) return segments;

    try {
        const response = await chatCompletion(
            resolveModelByRole("translation"),
            [
                { role: "system", content: buildTranslationScopeSelectionPrompt() },
                { role: "user", content: JSON.stringify(scopeSelectionPayload(segments, instruction)) },
            ],
            undefined,
            4096,
            0,
            { responseFormat: { type: "json_object" } }
        );
        const raw = response.choices[0]?.message?.content;
        const parsed = typeof raw === "string" ? stableJsonParse(raw) : null;
        const mode = String(parsed?.mode || "all").toLowerCase();
        if (mode !== "selected") return segments;

        const selected = normalizeSelectedSegments(segments, parsed?.rangeIds);
        if (!selected) return segments;
        console.log(`[SegmentedTranslation] Scope selected ${selected.length}/${segments.length} segments for translation.`);
        return selected;
    } catch (err: any) {
        console.warn(`[SegmentedTranslation] Scope selection failed; translating all segments. error=${err?.message || err}`);
        return segments;
    }
}

const TRANSLATE_BATCH_MAX_RETRIES = 2;
const TRANSLATE_BATCH_RETRY_DELAY_MS = 1500;
const TRANSLATE_REPAIR_CHUNK_SIZE = Number(process.env.TRANSLATION_REPAIR_CHUNK_SIZE || 4);
const TRANSLATE_REPAIR_MAX_ROUNDS = Number(process.env.TRANSLATION_REPAIR_MAX_ROUNDS || 2);

function missingSegmentIds(batch: TranslationBatch, results: Record<string, string>): string[] {
    return batch.segmentIds.filter((segmentId) => !(results[segmentId] ?? "").trim());
}

function chunkIds(ids: string[], size: number): string[][] {
    const chunks: string[][] = [];
    const boundedSize = Math.max(1, size);
    for (let i = 0; i < ids.length; i += boundedSize) {
        chunks.push(ids.slice(i, i + boundedSize));
    }
    return chunks;
}

function buildRepairBatch(batch: TranslationBatch, segmentIds: string[], repairRound: number, chunkIndex: number): TranslationBatch {
    return {
        ...batch,
        batchId: `${batch.batchId}_repair_${String(repairRound).padStart(2, "0")}_${String(chunkIndex).padStart(2, "0")}`,
        segmentIds,
        tokenEstimate: 0,
    };
}

export function buildTranslationBatchMessages(
    batch: TranslationBatch,
    batchSegments: TranslationSegment[],
    targetLanguage: SupportedTranslationLanguage,
    glossary: TranslationTerminologyEntry[] = [],
    stylePreferences = "",
): {
    messages: LLMMessage[];
    systemPrompt: string;
    glossarySelection: ReturnType<typeof selectGlossaryForBatch>;
} {
    const glossarySelection = selectGlossaryForBatch(batchSegments, targetLanguage, glossary);
    const sourceLanguage = detectTextLanguage(batchSegments.map(segment => segment.source).join("\n"));
    const standardGuidance = buildPatentTranslationStandardGuidance(batchSegments, sourceLanguage, targetLanguage);
    const systemPrompt = buildTranslationSystemPrompt(targetLanguage, glossarySelection.text, standardGuidance, stylePreferences);
    return {
        systemPrompt,
        glossarySelection,
        messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify(batchPromptPayload(batchSegments, batch)) },
        ],
    };
}

export function estimateTranslationOutputTokens(
    batchSegments: TranslationSegment[],
    maxOutputTokens = DEFAULT_OUTPUT_TOKENS,
): number {
    const sourceTokens = batchSegments.reduce((sum, segment) => sum + estimateTokens(segment.source), 0);
    const jsonAndAlignmentOverhead = batchSegments.length * 64;
    return Math.min(
        Math.max(1024, maxOutputTokens),
        Math.max(1024, Math.ceil(sourceTokens * 1.8 + jsonAndAlignmentOverhead)),
    );
}

async function translateBatchOnce(
    batch: TranslationBatch,
    batchSegments: TranslationSegment[],
    targetLanguage: SupportedTranslationLanguage,
    glossary: TranslationTerminologyEntry[] = [],
    stylePreferences = "",
    threadId?: string,
    allowUnchangedAfterExhaustiveRecovery = false,
): Promise<Record<string, string>> {
    if (threadId) throwIfExecutionCancelled(threadId);
    const { messages, systemPrompt, glossarySelection } = buildTranslationBatchMessages(
        batch,
        batchSegments,
        targetLanguage,
        glossary,
        stylePreferences,
    );
    getBus(threadId || "")?.emit_translation_prompt_audit({
        batchId: batch.batchId,
        targetLanguage,
        model: resolveModelByRole("translation"),
        promptVersion: "segmented-translation-v2",
        systemPromptHash: crypto.createHash("sha256").update(systemPrompt).digest("hex"),
        glossaryCount: glossarySelection.selected.length,
        selectedTerminology: glossarySelection.selected,
        stylePreferencesApplied: Boolean(stylePreferences.trim()),
        stylePreferencesHash: stylePreferences.trim()
            ? crypto.createHash("sha256").update(stylePreferences.trim()).digest("hex")
            : undefined,
        ...(process.env.TRANSLATION_PROMPT_AUDIT_CONTENT === "1" ? { systemPrompt, userPrompt: messages[1]?.content } : {}),
    });

    const response = await chatCompletion(
        resolveModelByRole("translation"),
        messages,
        undefined,
        estimateTranslationOutputTokens(batchSegments),
        0,
        {
            responseFormat: { type: "json_object" },
            thinking: "disabled",
        }
    );
    const responseUsage = response.usage || {};
    getBus(threadId || "")?.emit_translation_prompt_audit({
        phase: "completed",
        batchId: batch.batchId,
        requestedModel: response._flowmind?.requestedModel,
        resolvedModel: response._flowmind?.resolvedModel || response.model,
        provider: response._flowmind?.provider,
        promptTokens: Number(responseUsage.prompt_tokens ?? responseUsage.promptTokens ?? 0) || 0,
        completionTokens: Number(responseUsage.completion_tokens ?? responseUsage.completionTokens ?? 0) || 0,
        totalTokens: Number(responseUsage.total_tokens ?? responseUsage.totalTokens ?? 0)
            || (Number(responseUsage.prompt_tokens ?? responseUsage.promptTokens ?? 0) || 0)
                + (Number(responseUsage.completion_tokens ?? responseUsage.completionTokens ?? 0) || 0),
        responseCost: Number(response._flowmind?.responseCost || 0) || 0,
    });
    const raw = response.choices[0]?.message?.content;
    if (typeof raw !== "string" || raw.trim() === "") {
        const finishReason = String(response.choices[0]?.finish_reason || "unknown");
        const completionTokens = Number(responseUsage.completion_tokens ?? responseUsage.completionTokens ?? 0) || 0;
        const reasoningTokens = Number(responseUsage.completion_tokens_details?.reasoning_tokens || 0) || 0;
        throw new Error(
            `Empty translation response for ${batch.batchId} `
            + `(finishReason=${finishReason}, completionTokens=${completionTokens}, reasoningTokens=${reasoningTokens})`,
        );
    }
    const parsed = stableJsonParse(raw);
    const translations = parsed?.translations;
    if (translations && typeof translations === "object" && !Array.isArray(translations)) {
        const out: Record<string, string> = {};
        for (const segmentId of batch.segmentIds) {
            const target = translations[segmentId];
            if (typeof target === "string") {
                const originalSegment = batchSegments.find(s => s.id === segmentId);
                let cleaned = originalSegment ? cleanTranslatedSegment(originalSegment.source, target) : cleanTranslationOutput(target);
                if (originalSegment && shouldDeferUnchangedTranslation(
                    originalSegment.source,
                    cleaned,
                    targetLanguage,
                    allowUnchangedAfterExhaustiveRecovery,
                )) {
                    console.warn(`[translateBatchOnce] Deferring unchanged segment ${segmentId} for focused recovery.`);
                    continue;
                }
                out[segmentId] = cleaned;
            }
        }
        return out;
    }

    const rows = parsed?.segments;
    if (!Array.isArray(rows)) {
        throw new Error(`Invalid translation payload for ${batch.batchId}`);
    }

    const out: Record<string, string> = {};
    for (const row of rows) {
        if (!row || typeof row.id !== "string" || typeof row.target !== "string") continue;
        const originalSegment = batchSegments.find(s => s.id === row.id);
        let cleaned = originalSegment ? cleanTranslatedSegment(originalSegment.source, row.target) : cleanTranslationOutput(row.target);
        if (originalSegment && shouldDeferUnchangedTranslation(
            originalSegment.source,
            cleaned,
            targetLanguage,
            allowUnchangedAfterExhaustiveRecovery,
        )) {
            console.warn(`[translateBatchOnce] Deferring unchanged segment ${row.id} for focused recovery.`);
            continue;
        }
        out[row.id] = cleaned;
    }
    return out;
}

async function translateBatch(
    batch: TranslationBatch,
    segmentMap: Map<string, TranslationSegment>,
    targetLanguage: SupportedTranslationLanguage,
    glossary: TranslationTerminologyEntry[] = [],
    stylePreferences = "",
    threadId?: string,
): Promise<Record<string, string>> {
    const batchSegments = batch.segmentIds.map((id) => segmentMap.get(id)).filter((v): v is TranslationSegment => Boolean(v));

    let lastError: Error | null = null;
    let results: Record<string, string> = {};
    for (let attempt = 0; attempt <= TRANSLATE_BATCH_MAX_RETRIES; attempt++) {
        if (threadId) throwIfExecutionCancelled(threadId);
        try {
            const attemptResults = await translateBatchOnce(batch, batchSegments, targetLanguage, glossary, stylePreferences, threadId);
            results = { ...results, ...attemptResults };
            const missing = missingSegmentIds(batch, results);
            if (missing.length === 0) return results;

            lastError = new Error(`Incomplete translation payload for ${batch.batchId}: missing ${missing.join(", ")}`);
            console.warn(`[translateBatch] ${lastError.message}`);
        } catch (err: any) {
            lastError = err;
            console.warn(`[translateBatch] ${batch.batchId} attempt ${attempt + 1}/${TRANSLATE_BATCH_MAX_RETRIES + 1} failed: ${err?.message}`);
            if (isNonRetryableLLMError(err)) throw err;
        }

        if (attempt < TRANSLATE_BATCH_MAX_RETRIES) {
            await new Promise((r) => setTimeout(r, TRANSLATE_BATCH_RETRY_DELAY_MS));
        }
    }

    for (let repairRound = 1; repairRound <= TRANSLATE_REPAIR_MAX_ROUNDS; repairRound++) {
        const missing = missingSegmentIds(batch, results);
        if (missing.length === 0) return results;

        console.warn(`[translateBatch] Repairing ${missing.length} missing segments for ${batch.batchId}`);
        const chunks = chunkIds(missing, TRANSLATE_REPAIR_CHUNK_SIZE);

        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
            if (threadId) throwIfExecutionCancelled(threadId);
            const segmentIds = chunks[chunkIndex]!;
            const repairBatch = buildRepairBatch(batch, segmentIds, repairRound, chunkIndex + 1);
            const repairSegments = segmentIds.map((id) => segmentMap.get(id)).filter((v): v is TranslationSegment => Boolean(v));
            try {
                const repaired = await translateBatchOnce(repairBatch, repairSegments, targetLanguage, glossary, stylePreferences, threadId);
                results = { ...results, ...repaired };
            } catch (err: any) {
                lastError = err;
                console.warn(`[translateBatch] ${repairBatch.batchId} failed: ${err?.message}`);
                if (isNonRetryableLLMError(err)) throw err;
            }
        }
    }

    const remaining = missingSegmentIds(batch, results);
    if (remaining.length === 0) return results;

    console.warn(`[translateBatch] ${batch.batchId} has ${remaining.length} remaining segments. Running individual segment translation fallback...`);
    for (const segmentId of remaining) {
        if (threadId) throwIfExecutionCancelled(threadId);
        const seg = segmentMap.get(segmentId);
        if (!seg) continue;
        try {
            console.log(`[translateBatch] Translating segment ${segmentId} individually...`);
            const singleBatch: TranslationBatch = {
                batchId: `${batch.batchId}_single_${segmentId}`,
                segmentIds: [segmentId],
                tokenEstimate: estimateTokens(seg.source) + 48,
                contextWindow: {
                    sectionPath: batch.contextWindow.sectionPath,
                    prevSummaries: batch.contextWindow.prevSummaries,
                    nextSummaries: batch.contextWindow.nextSummaries,
                }
            };
            const singleResult = await translateBatchOnce(
                singleBatch,
                [seg],
                targetLanguage,
                glossary,
                stylePreferences,
                threadId,
                true,
            );
            if (singleResult[segmentId]) {
                results[segmentId] = singleResult[segmentId];
                console.log(`[translateBatch] Successfully translated segment ${segmentId} individually.`);
            }
        } catch (err: any) {
            console.error(`[translateBatch] Individual translation fallback failed for segment ${segmentId}: ${err?.message || err}`);
            if (isNonRetryableLLMError(err)) throw err;
        }
    }

    const finalRemaining = missingSegmentIds(batch, results);
    if (finalRemaining.length > 0) {
        console.warn(`[translateBatch] ${batch.batchId} failed after all retries, repairs, and individual fallbacks. Leaving ${finalRemaining.length} segments failed for QA/review: ${finalRemaining.join(", ")}`);
    }

    return results;
}

async function runWithConcurrency<T>(
    items: T[],
    worker: (item: T) => Promise<void>,
    concurrency: number
): Promise<void> {
    let index = 0;
    let firstError: unknown;
    const run = async () => {
        while (index < items.length && !firstError) {
            const current = items[index];
            index += 1;
            if (typeof current === "undefined") continue;
            try {
                await worker(current);
            } catch (error) {
                firstError = error;
            }
        }
    };
    const slots = Array.from({ length: Math.max(1, concurrency) }, () => run());
    await Promise.all(slots);
    if (firstError) throw firstError;
}

function duplicateIds(ids: string[]): string[] {
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
    return Array.from(counts.entries())
        .filter(([, count]) => count > 1)
        .map(([id]) => id)
        .sort();
}

export function reconcileTranslationSegments(input: {
    sourceSegments: TranslationSegment[];
    expectedSegments: TranslationSegment[];
    plannedSegmentIds: string[];
    draftSegments: Record<string, DraftSegmentValue | Record<string, unknown>>;
    outputOccurrences?: string[];
    requestedStatus?: "passed" | "failed" | "cancelled";
    error?: string;
    sourceExtractionAudits?: TranslationSourceExtractionAudit[];
}): TranslationReconciliationReport {
    const sourceSegmentIds = input.sourceSegments.map(segment => segment.id);
    const expectedOutputSegmentIds = input.expectedSegments.map(segment => segment.id);
    const expectedSet = new Set(expectedOutputSegmentIds);
    const plannedSet = new Set(input.plannedSegmentIds);
    const outputSegmentIds = Object.entries(input.draftSegments)
        .filter(([, value]) => typeof (value as any)?.target === "string" && String((value as any).target).trim().length > 0)
        .map(([id]) => id)
        .sort((left, right) => expectedOutputSegmentIds.indexOf(left) - expectedOutputSegmentIds.indexOf(right));
    const outputSet = new Set(outputSegmentIds);
    const outputOccurrences = input.outputOccurrences || outputSegmentIds;

    const skippedByScopeSegmentIds = sourceSegmentIds.filter(id => !expectedSet.has(id));
    const duplicateSourceSegmentIds = duplicateIds(sourceSegmentIds);
    const duplicateExpectedOutputSegmentIds = duplicateIds(expectedOutputSegmentIds);
    const missingPlannedSegmentIds = expectedOutputSegmentIds.filter(id => !plannedSet.has(id));
    const unexpectedPlannedSegmentIds = input.plannedSegmentIds.filter(id => !expectedSet.has(id));
    const duplicatePlannedSegmentIds = duplicateIds(input.plannedSegmentIds);
    const missingOutputSegmentIds = expectedOutputSegmentIds.filter(id => !outputSet.has(id));
    const unexpectedOutputSegmentIds = outputSegmentIds.filter(id => !expectedSet.has(id));
    const duplicateOutputSegmentIds = duplicateIds(outputOccurrences);
    const clean = duplicateSourceSegmentIds.length === 0
        && duplicateExpectedOutputSegmentIds.length === 0
        && missingPlannedSegmentIds.length === 0
        && unexpectedPlannedSegmentIds.length === 0
        && duplicatePlannedSegmentIds.length === 0
        && missingOutputSegmentIds.length === 0
        && unexpectedOutputSegmentIds.length === 0
        && duplicateOutputSegmentIds.length === 0;
    const requestedStatus = input.requestedStatus || "passed";

    return {
        version: 1,
        status: requestedStatus === "cancelled" ? "cancelled" : requestedStatus === "passed" && clean ? "passed" : "failed",
        phase: "translation",
        sourceSegmentCountKnown: true,
        sourceSegmentCount: sourceSegmentIds.length,
        expectedOutputSegmentCount: expectedOutputSegmentIds.length,
        plannedSegmentCount: input.plannedSegmentIds.length,
        outputSegmentCount: outputSegmentIds.length,
        sourceSegmentIds,
        expectedOutputSegmentIds,
        outputSegmentIds,
        duplicateSourceSegmentIds,
        duplicateExpectedOutputSegmentIds,
        skippedByScopeSegmentIds,
        missingPlannedSegmentIds,
        unexpectedPlannedSegmentIds: Array.from(new Set(unexpectedPlannedSegmentIds)),
        duplicatePlannedSegmentIds,
        missingOutputSegmentIds,
        unexpectedOutputSegmentIds,
        duplicateOutputSegmentIds,
        ...(input.sourceExtractionAudits?.length
            ? {
                sourceExtractionAudits: input.sourceExtractionAudits,
                unresolvedExtractionInputIds: input.sourceExtractionAudits.flatMap(audit =>
                    audit.failedInputIds.map(inputId => `${audit.docId}:${inputId}`)
                ),
                skippedByExtractionPolicyInputIds: input.sourceExtractionAudits.flatMap(audit =>
                    audit.skippedByPolicyInputIds.map(inputId => `${audit.docId}:${inputId}`)
                ),
            }
            : {}),
        ...(input.error ? { error: input.error } : {}),
        checkedAt: new Date().toISOString(),
    };
}

export async function runSegmentedTranslation(
    sourceText: string,
    threadId: string,
    options: SegmentedTranslationOptions = {}
): Promise<SegmentedTranslationResult> {
    const bus = getBus(threadId);
    const layoutBuild = options.layoutDocument?.pages?.length
        ? buildSegmentsFromLayout(options.layoutDocument)
        : undefined;
    const sourceSegments = layoutBuild?.segments.length ? layoutBuild.segments : buildSegments(sourceText);
    const segments = await selectSegmentsForTranslation(sourceSegments, options.scopeInstruction);
    const selectedSourceText = segments.map((segment) => segment.source).join("\n\n");
    let targetLanguage = options.targetLanguage ? normalizeTargetLanguage(options.targetLanguage) : undefined;
    if (!targetLanguage) {
        targetLanguage = detectTargetLanguage(selectedSourceText || sourceText);
    }
    const glossary = (options.glossary ?? []).map(normalizeGlossaryEntry).filter((entry): entry is TranslationTerminologyEntry => Boolean(entry));
    const stylePreferences = String(options.stylePreferences || "").trim();
    const batches = buildBatches(segments);
    const plannedSegmentIds = batches.flatMap(batch => batch.segmentIds);
    const segmentMap = new Map(segments.map((s) => [s.id, s]));
    const resumeDraftSegments = options.resumeDraftSegments || {};
    const {
        draftSegments,
        outputOccurrences,
        passThroughSegmentIds,
    } = initializeTranslationDraftSegments(segments, resumeDraftSegments, targetLanguage);
    if (passThroughSegmentIds.length > 0) {
        console.log(
            `[SegmentedTranslation] Preserved ${passThroughSegmentIds.length} language-neutral diagram/file identifiers `
            + `without provider translation: ${passThroughSegmentIds.join(", ")}`,
        );
    }
    const pendingBatches = batches
        .map(batch => ({
            ...batch,
            segmentIds: batch.segmentIds.filter(segmentId => !draftSegments[segmentId]),
        }))
        .filter(batch => batch.segmentIds.length > 0);
    console.log(
        `[SegmentedTranslation] Starting ${pendingBatches.length} provider batches with concurrency=${DEFAULT_CONCURRENCY}.`,
    );
    const checkpointPaths = options.checkpointPaths || {
        segments: "segments.json",
        draftSegments: "draft_segments.json",
        draft: "draft.txt",
        reconciliation: "translation_reconciliation.json",
        layout: "translation_layout.json",
    };

    const emitReconciliation = (
        requestedStatus: "passed" | "failed" | "cancelled",
        error?: string,
    ): TranslationReconciliationReport => {
        const report = reconcileTranslationSegments({
            sourceSegments,
            expectedSegments: segments,
            plannedSegmentIds,
            draftSegments,
            outputOccurrences,
            requestedStatus,
            error,
            sourceExtractionAudits: options.sourceExtractionAudits,
        });
        const serialized = JSON.stringify(report, null, 2);
        bus?.emit_vfs(checkpointPaths.reconciliation, serialized, report.status === "cancelled" ? { cancelled: true } : {});
        bus?.emit_translation_reconciliation(report);
        console.log(
            `[SegmentedTranslation] reconciliation status=${report.status} source=${report.sourceSegmentCount} `
            + `expected=${report.expectedOutputSegmentCount} planned=${report.plannedSegmentCount} output=${report.outputSegmentCount} `
            + `missing=${report.missingOutputSegmentIds.length} unexpected=${report.unexpectedOutputSegmentIds.length} `
            + `duplicate=${report.duplicateOutputSegmentIds.length}`
        );
        return report;
    };

    const planAudit = reconcileTranslationSegments({
        sourceSegments,
        expectedSegments: segments,
        plannedSegmentIds,
        draftSegments: Object.fromEntries(segments.map(segment => [segment.id, {
            target: "planned",
            status: "translated",
            batchId: "plan-audit",
            updatedAt: new Date().toISOString(),
        }])),
        outputOccurrences: plannedSegmentIds,
    });
    if (planAudit.duplicateSourceSegmentIds.length > 0
        || planAudit.duplicateExpectedOutputSegmentIds.length > 0
        || planAudit.missingPlannedSegmentIds.length > 0
        || planAudit.unexpectedPlannedSegmentIds.length > 0
        || planAudit.duplicatePlannedSegmentIds.length > 0) {
        const report = emitReconciliation("failed", "Segment plan coverage mismatch before translation");
        bus?.emit_translation_failed("Segment plan coverage mismatch before translation", report.missingPlannedSegmentIds);
        throw new Error("Segment plan coverage mismatch before translation");
    }

    const meta: TranslationSegmentMeta[] = segments.map((s) => ({
        id: s.id,
        order: s.order,
        type: s.type,
        source: s.source,
        pageNumber: s.pageNumber,
        headingLevel: s.headingLevel,
        listKind: s.listKind,
        tableRowIndex: s.tableRowIndex,
        layoutBlockId: s.layoutBlockId,
        layoutKind: s.layoutKind,
        box2d: s.box2d,
        rotation: s.rotation,
        layoutStyle: s.layoutStyle,
    }));
    bus?.emit_segment_parsed(segments.length, meta);
    bus?.emit_vfs(checkpointPaths.segments, JSON.stringify(meta, null, 2));
    if (layoutBuild?.layoutDocument && checkpointPaths.layout) {
        bus?.emit_vfs(checkpointPaths.layout, JSON.stringify(layoutBuild.layoutDocument, null, 2));
    }
    // Establish one authoritative base document. Subsequent batches only send
    // RFC 6902 operations; the completed tool still publishes a final snapshot.
    bus?.emit_vfs(checkpointPaths.draftSegments, JSON.stringify(draftSegments), { revision: 0 });
    let draftSegmentsRevision = 0;

    let done = Object.keys(draftSegments).length;
    const progressLogEvery = Math.max(1, Number(process.env.TRANSLATION_PROGRESS_LOG_EVERY || 10));
    const logTranslationHeartbeat = (completed: number) => {
        if (completed !== segments.length && completed % progressLogEvery !== 0) return;
        console.log(
            `[TranslationHeartbeat] stage=translate done=${completed} total=${segments.length} `
            + `percent=${translationProgressPercent(completed, segments.length)}`,
        );
    };
    if (done > 0) {
        bus?.emit_translation_progress({
            done,
            total: segments.length,
            percent: translationProgressPercent(done, segments.length),
        });
        logTranslationHeartbeat(done);
    }
    const failedIds = new Set<string>();
    const commitBatchResults = (batch: TranslationBatch, results: Record<string, string>) => {
        const patchOperations: JsonPatchOperation[] = [];
        for (const segmentId of batch.segmentIds) {
            const target = (results[segmentId] ?? "").trim();
            if (!target) {
                failedIds.add(segmentId);
                console.warn(`[runBatch] Missing translated segment: ${segmentId} in ${batch.batchId}, marking as failed`);
                continue;
            }
            draftSegments[segmentId] = {
                target,
                status: "translated",
                batchId: batch.batchId,
                updatedAt: new Date().toISOString(),
            };
            failedIds.delete(segmentId);
            patchOperations.push({
                op: "add",
                path: `/${segmentId.replaceAll("~", "~0").replaceAll("/", "~1")}`,
                value: draftSegments[segmentId],
            });
            outputOccurrences.push(segmentId);
            const seg = segmentMap.get(segmentId);
            if (seg) {
                bus?.emit_segment_translated({
                    id: seg.id,
                    order: seg.order,
                    target,
                    batchId: batch.batchId,
                });
            }
            done += 1;
            bus?.emit_translation_progress({
                done,
                total: segments.length,
                percent: translationProgressPercent(done, segments.length),
            });
            logTranslationHeartbeat(done);
        }
        if (patchOperations.length > 0) {
            const baseRevision = draftSegmentsRevision;
            draftSegmentsRevision += 1;
            bus?.emit_vfs_patch(
                checkpointPaths.draftSegments,
                baseRevision,
                draftSegmentsRevision,
                patchOperations,
            );
        }
    };
    const runBatch = async (batch: TranslationBatch) => {
        throwIfExecutionCancelled(threadId);
        const results = await translateBatch(batch, segmentMap, targetLanguage, glossary, stylePreferences, threadId);
        commitBatchResults(batch, results);
    };

    try {
        await runWithConcurrency(
            pendingBatches,
            async (batch) => await runBatch(batch),
            DEFAULT_CONCURRENCY
        );
    } catch (err: any) {
        const errorMessage = err?.message ?? "Translation pipeline failed";
        const cancelled = /cancel/i.test(String(err?.name || "")) || /cancel/i.test(String(errorMessage));
        const report = emitReconciliation(cancelled ? "cancelled" : "failed", errorMessage);
        const failedSegmentIds = Array.from(new Set([
            ...failedIds,
            ...report.missingOutputSegmentIds,
        ]));
        bus?.emit_translation_failed(errorMessage, failedSegmentIds);
        throw err;
    }

    const finalMissingSegments = segments.filter(segment => !draftSegments[segment.id]);
    if (finalMissingSegments.length > 0) {
        console.warn(
            `[SegmentedTranslation] Running final focused recovery for ${finalMissingSegments.length} segments: `
            + finalMissingSegments.map(segment => segment.id).join(", ")
        );
        await runWithConcurrency(
            finalMissingSegments,
            async (segment) => {
                throwIfExecutionCancelled(threadId);
                const recoveryBatch: TranslationBatch = {
                    batchId: `final_recovery_${segment.id}`,
                    segmentIds: [segment.id],
                    tokenEstimate: estimateTokens(segment.source) + 48,
                    contextWindow: {
                        sectionPath: [],
                        prevSummaries: [],
                        nextSummaries: [],
                    },
                };
                try {
                    const recovered = await translateBatch(
                        recoveryBatch,
                        segmentMap,
                        targetLanguage,
                        glossary,
                        stylePreferences,
                        threadId,
                    );
                    commitBatchResults(recoveryBatch, recovered);
                } catch (err: any) {
                    console.error(
                        `[SegmentedTranslation] Final focused recovery failed for ${segment.id}: ${err?.message || err}`
                    );
                    if (isNonRetryableLLMError(err)) throw err;
                }
            },
            Math.min(2, DEFAULT_CONCURRENCY),
        );
    }

    const reconciliation = emitReconciliation("passed");
    if (reconciliation.status !== "passed") {
        bus?.emit_translation_failed("Segment reconciliation failed after translation", reconciliation.missingOutputSegmentIds);
        throw new Error("Segment count mismatch after translation");
    }

    const orderedDraft = segments
        .sort((a, b) => a.order - b.order)
        .map((s) => draftSegments[s.id]?.target ?? "")
        .join("\n\n");

    return {
        segments,
        draftSegments,
        draft: orderedDraft,
        reconciliation,
        ...(layoutBuild?.layoutDocument ? { layoutDocument: layoutBuild.layoutDocument } : {}),
    };
}
