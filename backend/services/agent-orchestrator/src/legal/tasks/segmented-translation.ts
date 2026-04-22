import type { TranslationSegment, TranslationSegmentMeta } from "@flowmind/contracts";
import { chatCompletion, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { getBus } from "../stream/agent-bus";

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
}

interface TranslationBatch {
    batchId: string;
    segmentIds: string[];
    tokenEstimate: number;
    contextWindow: {
        sectionCatalog: string[];
        prevSummaries: string[];
        nextSummaries: string[];
    };
}

const DEFAULT_MAX_INPUT_TOKENS = Number(process.env.TRANSLATION_MAX_INPUT_TOKENS || 6000);
const DEFAULT_RESERVED_OUTPUT_TOKENS = Number(process.env.TRANSLATION_RESERVED_OUTPUT_TOKENS || 2000);
const DEFAULT_CONCURRENCY = Number(process.env.TRANSLATION_BATCH_CONCURRENCY || 3);
const MAX_SEGMENT_RETRY = 2;

function normalizeText(text: string): string {
    return text.replace(/\r\n/g, "\n").trim();
}

function isHeading(line: string): { yes: boolean; level?: number } {
    const hash = line.match(/^\s*(#{1,6})\s+\S/);
    if (hash) return { yes: true, level: (hash[1] ?? "").length };
    if (/^\s*(?:第[一二三四五六七八九十百千]+[章节条款]|article\s+[ivx0-9a-z]+)/i.test(line)) {
        return { yes: true, level: 2 };
    }
    return { yes: false };
}

function detectListKind(line: string): TranslationSegment["listKind"] | null {
    if (/^\s*[-*+]\s+\S/.test(line)) return "unordered";
    if (/^\s*\d+[.)]\s+\S/.test(line)) return "ordered";
    if (/^\s*[一二三四五六七八九十百千]+[、.)]\s+\S/.test(line)) return "chinese_ordered";
    return null;
}

function isTableRow(line: string): boolean {
    return /^\s*\|.*\|\s*$/.test(line);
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
    const text = normalizeText(sourceText);
    if (!text) return [];

    const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    const segments: TranslationSegment[] = [];
    let order = 0;

    for (const block of blocks) {
        const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0) continue;

        if (lines.every(isTableRow)) {
            for (let i = 0; i < lines.length; i++) {
                segments.push(createSegment(lines[i]!, order++, "table_row", { tableRowIndex: i }));
            }
            continue;
        }

        if (lines.length === 1) {
            const heading = isHeading(lines[0]!);
            if (heading.yes) {
                segments.push(createSegment(lines[0]!, order++, "heading", { headingLevel: heading.level }));
                continue;
            }
        }

        const allList = lines.every((line) => detectListKind(line));
        if (allList) {
            for (const line of lines) {
                segments.push(createSegment(line, order++, "list_item", { listKind: detectListKind(line) ?? undefined }));
            }
            continue;
        }

        segments.push(createSegment(lines.join("\n"), order++, "paragraph"));
    }

    return segments;
}

function truncateForSummary(text: string, max = 72): string {
    const t = text.replace(/\s+/g, " ").trim();
    if (t.length <= max) return t;
    return `${t.slice(0, max - 3)}...`;
}

function buildSectionCatalog(segments: TranslationSegment[]): string[] {
    return segments.map((s, idx) => {
        const label = s.type === "heading" ? "H" : s.type === "list_item" ? "L" : s.type === "table_row" ? "T" : "P";
        return `${idx + 1}. [${label}] ${truncateForSummary(s.source, 64)}`;
    });
}

export function buildBatches(
    segments: TranslationSegment[],
    maxInputTokens = DEFAULT_MAX_INPUT_TOKENS,
    reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS
): TranslationBatch[] {
    const budget = Math.max(500, maxInputTokens - reservedOutputTokens);
    const batches: TranslationBatch[] = [];
    const sectionCatalog = buildSectionCatalog(segments);

    let cursor = 0;
    let batchNum = 1;
    while (cursor < segments.length) {
        const start = cursor;
        let tokenSum = 0;
        const ids: string[] = [];

        while (cursor < segments.length) {
            const seg = segments[cursor]!;
            const next = estimateTokens(seg.source) + 48;
            if (ids.length > 0 && tokenSum + next > budget) break;
            ids.push(seg.id);
            tokenSum += next;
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
                sectionCatalog,
                prevSummaries,
                nextSummaries,
            },
        });
        batchNum += 1;
    }

    return batches;
}

function stableJsonParse(raw: string): any {
    const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const first = stripped.indexOf("{");
    const last = stripped.lastIndexOf("}");
    const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;

    try {
        return JSON.parse(candidate);
    } catch {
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
        return JSON.parse(escaped);
    }
}

function batchPromptPayload(batchSegments: TranslationSegment[], batch: TranslationBatch) {
    return {
        task: "Translate each segment into target language while preserving one-to-one alignment.",
        currentBatch: {
            batchId: batch.batchId,
            segmentCount: batchSegments.length,
            segmentIds: batch.segmentIds,
        },
        sections: batch.contextWindow.sectionCatalog,
        previousContext: batch.contextWindow.prevSummaries,
        nextContext: batch.contextWindow.nextSummaries,
        segments: batchSegments.map((s) => ({ id: s.id, order: s.order, type: s.type, source: s.source })),
        outputSchema: { segments: [{ id: "seg_0001", target: "..." }] },
    };
}

function translationSystemPrompt(targetLanguage: "zh" | "en"): string {
    return [
        "You are a strict legal translator.",
        "Translate segment-by-segment with exact 1:1 alignment.",
        "Do not merge or split segments.",
        "Output valid JSON only: {\"segments\":[{\"id\":\"...\",\"target\":\"...\"}]}",
        "Preserve markdown markers and table row structure exactly.",
        targetLanguage === "zh"
            ? "Target language is Chinese."
            : "Target language is English.",
    ].join(" ");
}

function detectTargetLanguage(sourceText: string): "zh" | "en" {
    const cjk = (sourceText.match(/[\u3400-\u9fff]/g) ?? []).length;
    const ascii = (sourceText.match(/[A-Za-z]/g) ?? []).length;
    return cjk > ascii ? "en" : "zh";
}

async function translateBatch(
    batch: TranslationBatch,
    segmentMap: Map<string, TranslationSegment>,
    targetLanguage: "zh" | "en"
): Promise<Record<string, string>> {
    const batchSegments = batch.segmentIds.map((id) => segmentMap.get(id)).filter((v): v is TranslationSegment => Boolean(v));
    const messages: LLMMessage[] = [
        { role: "system", content: translationSystemPrompt(targetLanguage) },
        { role: "user", content: JSON.stringify(batchPromptPayload(batchSegments, batch)) },
    ];

    const response = await chatCompletion(resolveModelByRole("drafting"), messages, undefined, 4096);
    const raw = response.choices[0]?.message?.content;
    if (typeof raw !== "string" || raw.trim() === "") {
        throw new Error(`Empty translation response for ${batch.batchId}`);
    }
    const parsed = stableJsonParse(raw);
    const rows = parsed?.segments;
    if (!Array.isArray(rows)) {
        throw new Error(`Invalid translation payload for ${batch.batchId}`);
    }

    const out: Record<string, string> = {};
    for (const row of rows) {
        if (!row || typeof row.id !== "string" || typeof row.target !== "string") continue;
        out[row.id] = row.target.trim();
    }
    return out;
}

function isTransientError(err: unknown): boolean {
    const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
    return msg.includes("429") || msg.includes("timeout") || msg.includes("rate") || msg.includes("quota");
}

async function translateBatchWithRetry(
    batch: TranslationBatch,
    segmentMap: Map<string, TranslationSegment>,
    targetLanguage: "zh" | "en"
): Promise<Record<string, string>> {
    let attempt = 0;
    let lastError: unknown = null;
    while (attempt <= MAX_SEGMENT_RETRY) {
        try {
            return await translateBatch(batch, segmentMap, targetLanguage);
        } catch (err) {
            lastError = err;
            attempt += 1;
            if (attempt > MAX_SEGMENT_RETRY) break;
            const delay = isTransientError(err) ? 500 * attempt : 250 * attempt;
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }
    throw lastError;
}

async function runWithConcurrency<T>(
    items: T[],
    worker: (item: T) => Promise<void>,
    concurrency: number
): Promise<void> {
    let index = 0;
    const run = async () => {
        while (index < items.length) {
            const current = items[index];
            index += 1;
            if (typeof current === "undefined") continue;
            await worker(current);
        }
    };
    const slots = Array.from({ length: Math.max(1, concurrency) }, () => run());
    await Promise.all(slots);
}

export async function runSegmentedTranslation(sourceText: string, threadId: string): Promise<SegmentedTranslationResult> {
    const bus = getBus(threadId);
    const segments = buildSegments(sourceText);
    const targetLanguage = detectTargetLanguage(sourceText);
    const batches = buildBatches(segments);
    const segmentMap = new Map(segments.map((s) => [s.id, s]));
    const draftSegments: Record<string, DraftSegmentValue> = {};

    const meta: TranslationSegmentMeta[] = segments.map((s) => ({ id: s.id, order: s.order, type: s.type, source: s.source }));
    bus?.emit_segment_parsed(segments.length, meta);

    let done = 0;
    const failedIds = new Set<string>();
    const runBatch = async (batch: TranslationBatch) => {
        const results = await translateBatchWithRetry(batch, segmentMap, targetLanguage);
        for (const segmentId of batch.segmentIds) {
            const target = (results[segmentId] ?? "").trim();
            if (!target) {
                failedIds.add(segmentId);
                continue;
            }
            draftSegments[segmentId] = {
                target,
                status: "translated",
                batchId: batch.batchId,
                updatedAt: new Date().toISOString(),
            };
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
                percent: segments.length > 0 ? Math.round((done / segments.length) * 100) : 100,
            });
        }
    };

    try {
        const failedBatches: { batch: TranslationBatch; err: any }[] = [];
        await runWithConcurrency(
            batches,
            async (batch) => {
                try {
                    await runBatch(batch);
                } catch (err: any) {
                    failedBatches.push({ batch, err });
                }
            },
            DEFAULT_CONCURRENCY
        );

        if (failedBatches.length > 0) {
            const shouldFallbackSerial = failedBatches.every((b) => isTransientError(b.err));
            if (!shouldFallbackSerial) {
                throw failedBatches[0]?.err ?? new Error("Translation batch failed");
            }
            for (const item of failedBatches) {
                await runBatch(item.batch);
            }
        }
    } catch (err: any) {
        bus?.emit_translation_failed(err?.message ?? "Translation pipeline failed", Array.from(failedIds));
        throw err;
    }

    const missing = segments.filter((s) => !draftSegments[s.id]).map((s) => s.id);
    if (segments.length !== Object.keys(draftSegments).length || missing.length > 0) {
        bus?.emit_translation_failed("Segment count mismatch after translation", missing);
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
    };
}
