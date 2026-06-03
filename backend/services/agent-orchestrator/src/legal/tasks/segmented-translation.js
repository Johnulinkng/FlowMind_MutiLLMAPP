"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildSegments = buildSegments;
exports.buildBatches = buildBatches;
exports.runSegmentedTranslation = runSegmentedTranslation;
const client_1 = require("../llm/client");
const model_routing_1 = require("../llm/model-routing");
const agent_bus_1 = require("../stream/agent-bus");
const prompts_1 = require("../prompts");
const DEFAULT_MAX_INPUT_TOKENS = Number(process.env.TRANSLATION_MAX_INPUT_TOKENS || 6000);
const DEFAULT_RESERVED_OUTPUT_TOKENS = Number(process.env.TRANSLATION_RESERVED_OUTPUT_TOKENS || 2000);
const DEFAULT_CONCURRENCY = Number(process.env.TRANSLATION_BATCH_CONCURRENCY || 3);
const DEFAULT_MAX_SEGMENTS_PER_BATCH = Number(process.env.TRANSLATION_MAX_SEGMENTS_PER_BATCH || 6);
const DEFAULT_OUTPUT_TOKENS = Number(process.env.TRANSLATION_OUTPUT_TOKENS || 16384);
const PAGE_BREAK_RE = /<§§FM_PAGE:(\d+)§§>/g;
function normalizeText(text) {
    return text.replace(/\r\n/g, "\n").trim();
}
function isHeading(line) {
    const hash = line.match(/^\s*(#{1,6})\s+\S/);
    if (hash)
        return { yes: true, level: (hash[1] ?? "").length };
    if (/^\s*(?:第[一二三四五六七八九十百千]+[章节条款]|article\s+[ivx0-9a-z]+)/i.test(line)) {
        return { yes: true, level: 2 };
    }
    return { yes: false };
}
function detectListKind(line) {
    if (/^\s*[-*+]\s+\S/.test(line))
        return "unordered";
    if (/^\s*\d+[.)]\s+\S/.test(line))
        return "ordered";
    if (/^\s*[一二三四五六七八九十百千]+[、.)]\s+\S/.test(line))
        return "chinese_ordered";
    return null;
}
function isTableRow(line) {
    return /^\s*\|.*\|\s*$/.test(line);
}
function splitSourceBlocksByPageMarker(text) {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const blocks = [];
    let currentPageNumber = null;
    let buffer = [];
    const flushBuffer = () => {
        if (buffer.length === 0)
            return;
        const chunk = buffer.join("\n").trim();
        buffer = [];
        if (!chunk)
            return;
        for (const paragraph of chunk.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
            blocks.push({ text: paragraph, pageNumber: currentPageNumber });
        }
    };
    for (const line of lines) {
        let cursor = 0;
        while (cursor < line.length) {
            PAGE_BREAK_RE.lastIndex = cursor;
            const match = PAGE_BREAK_RE.exec(line);
            if (!match)
                break;
            const before = line.slice(cursor, match.index);
            if (before)
                buffer.push(before);
            flushBuffer();
            const parsed = Number.parseInt(match[1] ?? "", 10);
            currentPageNumber = Number.isFinite(parsed) ? parsed : null;
            cursor = match.index + match[0].length;
        }
        if (cursor < line.length) {
            buffer.push(line.slice(cursor));
        }
        else if (cursor === 0) {
            buffer.push(line);
        }
    }
    flushBuffer();
    return blocks;
}
function estimateTokens(text) {
    const asciiWords = (text.match(/[A-Za-z0-9]+/g) ?? []).length;
    const cjkChars = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
    const others = Math.max(0, text.length - cjkChars);
    return Math.ceil(asciiWords * 1.3 + cjkChars * 1.05 + others * 0.25);
}
function createSegment(source, order, type, extras = {}) {
    const idx = String(order + 1).padStart(4, "0");
    return {
        id: `seg_${idx}`,
        order,
        type,
        source: source.trim(),
        ...extras,
    };
}
function buildSegments(sourceText) {
    const text = normalizeText(sourceText);
    if (!text)
        return [];
    const blocks = splitSourceBlocksByPageMarker(text);
    const segments = [];
    let order = 0;
    for (const block of blocks) {
        const lines = block.text.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0)
            continue;
        if (lines.every(isTableRow)) {
            for (let i = 0; i < lines.length; i++) {
                segments.push(createSegment(lines[i], order++, "table_row", {
                    tableRowIndex: i,
                    pageNumber: block.pageNumber ?? undefined,
                }));
            }
            continue;
        }
        if (lines.length === 1) {
            const heading = isHeading(lines[0]);
            if (heading.yes) {
                segments.push(createSegment(lines[0], order++, "heading", {
                    headingLevel: heading.level,
                    pageNumber: block.pageNumber ?? undefined,
                }));
                continue;
            }
        }
        const allList = lines.every((line) => detectListKind(line));
        if (allList) {
            for (const line of lines) {
                segments.push(createSegment(line, order++, "list_item", {
                    listKind: detectListKind(line) ?? undefined,
                    pageNumber: block.pageNumber ?? undefined,
                }));
            }
            continue;
        }
        segments.push(createSegment(lines.join("\n"), order++, "paragraph", { pageNumber: block.pageNumber ?? undefined }));
    }
    return segments;
}
function truncateForSummary(text, max = 72) {
    const t = text.replace(/\s+/g, " ").trim();
    if (t.length <= max)
        return t;
    return `${t.slice(0, max - 3)}...`;
}
function buildSectionCatalog(segments) {
    return segments.map((s, idx) => {
        const label = s.type === "heading" ? "H" : s.type === "list_item" ? "L" : s.type === "table_row" ? "T" : "P";
        return `${idx + 1}. [${label}] ${truncateForSummary(s.source, 64)}`;
    });
}
function buildBatches(segments, maxInputTokens = DEFAULT_MAX_INPUT_TOKENS, reservedOutputTokens = DEFAULT_RESERVED_OUTPUT_TOKENS, maxSegmentsPerBatch = DEFAULT_MAX_SEGMENTS_PER_BATCH) {
    const budget = Math.max(500, maxInputTokens - reservedOutputTokens);
    const segmentLimit = Math.max(1, maxSegmentsPerBatch);
    const batches = [];
    const sectionCatalog = buildSectionCatalog(segments);
    let cursor = 0;
    let batchNum = 1;
    while (cursor < segments.length) {
        const start = cursor;
        let tokenSum = 0;
        const ids = [];
        while (cursor < segments.length) {
            const seg = segments[cursor];
            const next = estimateTokens(seg.source) + 48;
            if (ids.length >= segmentLimit)
                break;
            if (ids.length > 0 && tokenSum + next > budget)
                break;
            ids.push(seg.id);
            tokenSum += next;
            cursor += 1;
        }
        if (ids.length === 0) {
            ids.push(segments[cursor].id);
            tokenSum = estimateTokens(segments[cursor].source) + 48;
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
function stableJsonParse(raw) {
    const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const first = stripped.indexOf("{");
    const last = stripped.lastIndexOf("}");
    const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;
    try {
        return JSON.parse(candidate);
    }
    catch {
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
                if (ch === "\n")
                    escaped += "\\n";
                else if (ch === "\r")
                    escaped += "\\r";
                else if (ch === "\t")
                    escaped += "\\t";
                continue;
            }
            escaped += ch;
        }
        try {
            return JSON.parse(escaped);
        }
        catch {
            // Phase 2: attempt to repair truncated JSON by closing open strings/brackets
            let repaired = escaped;
            if (inString)
                repaired += '"';
            // Count open brackets and close them
            let openBraces = 0;
            let openBrackets = 0;
            let inStr = false;
            let esc = false;
            for (const c of repaired) {
                if (esc) {
                    esc = false;
                    continue;
                }
                if (c === '\\') {
                    esc = true;
                    continue;
                }
                if (c === '"') {
                    inStr = !inStr;
                    continue;
                }
                if (inStr)
                    continue;
                if (c === '{')
                    openBraces++;
                else if (c === '}')
                    openBraces--;
                else if (c === '[')
                    openBrackets++;
                else if (c === ']')
                    openBrackets--;
            }
            for (let i = 0; i < openBrackets; i++)
                repaired += ']';
            for (let i = 0; i < openBraces; i++)
                repaired += '}';
            try {
                return JSON.parse(repaired);
            }
            catch (finalErr) {
                console.error(`[stableJsonParse] All parse attempts failed. Raw length=${raw.length}, last error: ${finalErr?.message}`);
                console.error(`[stableJsonParse] Raw tail: ${raw.substring(raw.length - 200)}`);
                throw new Error(`JSON parse failed after repair attempts: ${finalErr?.message}`);
            }
        }
    }
}
function batchPromptPayload(batchSegments, batch) {
    const translationsShape = Object.fromEntries(batch.segmentIds.map((id) => [id, "..."]));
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
        outputSchema: { translations: translationsShape },
    };
}
function detectTargetLanguage(sourceText) {
    const cjk = (sourceText.match(/[\u3400-\u9fff]/g) ?? []).length;
    const ascii = (sourceText.match(/[A-Za-z]/g) ?? []).length;
    return cjk > ascii ? "en" : "zh";
}
function normalizeGlossaryEntry(entry) {
    const zh = String(entry?.zh || "").trim();
    const en = String(entry?.en || "").trim();
    if (!zh || !en)
        return null;
    return {
        zh,
        en,
        ...(entry.domain ? { domain: String(entry.domain).trim() } : {}),
        ...(entry.source ? { source: String(entry.source).trim() } : {}),
    };
}
function glossarySourceTerm(entry, targetLanguage) {
    return targetLanguage === "en" ? entry.zh : entry.en;
}
function glossaryTargetTerm(entry, targetLanguage) {
    return targetLanguage === "en" ? entry.en : entry.zh;
}
function sourceContainsTerm(sourceText, term, targetLanguage) {
    if (!term)
        return false;
    if (targetLanguage === "en")
        return sourceText.includes(term);
    const lowerSource = sourceText.toLowerCase();
    const lowerTerm = term.toLowerCase();
    let cursor = 0;
    while (cursor < lowerSource.length) {
        const index = lowerSource.indexOf(lowerTerm, cursor);
        if (index < 0)
            return false;
        const before = index > 0 ? sourceText[index - 1] : "";
        const after = index + term.length < sourceText.length ? sourceText[index + term.length] : "";
        if (!/[A-Za-z0-9]/.test(before || "") && !/[A-Za-z0-9]/.test(after || ""))
            return true;
        cursor = index + 1;
    }
    return false;
}
function formatGlossaryForBatch(batchSegments, targetLanguage, glossary = []) {
    const sourceText = batchSegments.map((segment) => segment.source).join("\n");
    const seen = new Set();
    const rows = [];
    for (const rawEntry of glossary) {
        const entry = normalizeGlossaryEntry(rawEntry);
        if (!entry)
            continue;
        const sourceTerm = glossarySourceTerm(entry, targetLanguage);
        const targetTerm = glossaryTargetTerm(entry, targetLanguage);
        if (!sourceContainsTerm(sourceText, sourceTerm, targetLanguage))
            continue;
        const key = `${sourceTerm}\u0000${targetTerm}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        const meta = [entry.domain, entry.source].filter(Boolean).join(", ");
        rows.push(`- ${sourceTerm} => ${targetTerm}${meta ? ` (${meta})` : ""}`);
        if (rows.length >= 80)
            break;
    }
    return rows.join("\n");
}
function scopeSelectionSystemPrompt() {
    return [
        "You select which document segments should be translated.",
        "Default to all segments unless the user's request clearly asks for a subset.",
        "Return JSON only: {\"mode\":\"all\"} or {\"mode\":\"selected\",\"segmentIds\":[\"seg_0001\"]}.",
        "If unsure, use mode all.",
    ].join(" ");
}
function scopeSelectionPayload(segments, scopeInstruction) {
    return {
        userRequest: scopeInstruction,
        segments: segments.map((s) => ({
            id: s.id,
            order: s.order,
            type: s.type,
            pageNumber: s.pageNumber,
            sourcePreview: truncateForSummary(s.source, 220),
        })),
    };
}
function normalizeSelectedSegments(segments, selectedIds) {
    if (!Array.isArray(selectedIds))
        return null;
    const requested = new Set(selectedIds
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter(Boolean));
    if (requested.size === 0)
        return null;
    const selected = segments.filter((segment) => requested.has(segment.id));
    if (selected.length === 0 || selected.length === segments.length)
        return null;
    return selected;
}
async function selectSegmentsForTranslation(segments, scopeInstruction) {
    const instruction = String(scopeInstruction || "").trim();
    if (!instruction || segments.length <= 1)
        return segments;
    try {
        const response = await (0, client_1.chatCompletion)((0, model_routing_1.resolveModelByRole)("translation"), [
            { role: "system", content: scopeSelectionSystemPrompt() },
            { role: "user", content: JSON.stringify(scopeSelectionPayload(segments, instruction)) },
        ], undefined, 4096, 0, { responseFormat: { type: "json_object" } });
        const raw = response.choices[0]?.message?.content;
        const parsed = typeof raw === "string" ? stableJsonParse(raw) : null;
        const mode = String(parsed?.mode || "all").toLowerCase();
        if (mode !== "selected")
            return segments;
        const selected = normalizeSelectedSegments(segments, parsed?.segmentIds);
        if (!selected)
            return segments;
        console.log(`[SegmentedTranslation] Scope selected ${selected.length}/${segments.length} segments for translation.`);
        return selected;
    }
    catch (err) {
        console.warn(`[SegmentedTranslation] Scope selection failed; translating all segments. error=${err?.message || err}`);
        return segments;
    }
}
const TRANSLATE_BATCH_MAX_RETRIES = 2;
const TRANSLATE_BATCH_RETRY_DELAY_MS = 1500;
const TRANSLATE_REPAIR_CHUNK_SIZE = Number(process.env.TRANSLATION_REPAIR_CHUNK_SIZE || 4);
const TRANSLATE_REPAIR_MAX_ROUNDS = Number(process.env.TRANSLATION_REPAIR_MAX_ROUNDS || 2);
function missingSegmentIds(batch, results) {
    return batch.segmentIds.filter((segmentId) => !(results[segmentId] ?? "").trim());
}
function chunkIds(ids, size) {
    const chunks = [];
    const boundedSize = Math.max(1, size);
    for (let i = 0; i < ids.length; i += boundedSize) {
        chunks.push(ids.slice(i, i + boundedSize));
    }
    return chunks;
}
function buildRepairBatch(batch, segmentIds, repairRound, chunkIndex) {
    return {
        ...batch,
        batchId: `${batch.batchId}_repair_${String(repairRound).padStart(2, "0")}_${String(chunkIndex).padStart(2, "0")}`,
        segmentIds,
        tokenEstimate: 0,
    };
}
async function translateBatchOnce(batch, batchSegments, targetLanguage, glossary = []) {
    const glossaryText = formatGlossaryForBatch(batchSegments, targetLanguage, glossary);
    const messages = [
        { role: "system", content: (0, prompts_1.buildTranslationSystemPrompt)(targetLanguage, glossaryText) },
        { role: "user", content: JSON.stringify(batchPromptPayload(batchSegments, batch)) },
    ];
    const response = await (0, client_1.chatCompletion)((0, model_routing_1.resolveModelByRole)("translation"), messages, undefined, DEFAULT_OUTPUT_TOKENS, 0, { responseFormat: { type: "json_object" } });
    const raw = response.choices[0]?.message?.content;
    if (typeof raw !== "string" || raw.trim() === "") {
        throw new Error(`Empty translation response for ${batch.batchId}`);
    }
    const parsed = stableJsonParse(raw);
    const translations = parsed?.translations;
    if (translations && typeof translations === "object" && !Array.isArray(translations)) {
        const out = {};
        for (const segmentId of batch.segmentIds) {
            const target = translations[segmentId];
            if (typeof target === "string") {
                out[segmentId] = target.trim();
            }
        }
        return out;
    }
    const rows = parsed?.segments;
    if (!Array.isArray(rows)) {
        throw new Error(`Invalid translation payload for ${batch.batchId}`);
    }
    const out = {};
    for (const row of rows) {
        if (!row || typeof row.id !== "string" || typeof row.target !== "string")
            continue;
        out[row.id] = row.target.trim();
    }
    return out;
}
async function translateBatch(batch, segmentMap, targetLanguage, glossary = []) {
    const batchSegments = batch.segmentIds.map((id) => segmentMap.get(id)).filter((v) => Boolean(v));
    let lastError = null;
    let results = {};
    for (let attempt = 0; attempt <= TRANSLATE_BATCH_MAX_RETRIES; attempt++) {
        try {
            results = await translateBatchOnce(batch, batchSegments, targetLanguage, glossary);
            const missing = missingSegmentIds(batch, results);
            if (missing.length === 0)
                return results;
            lastError = new Error(`Incomplete translation payload for ${batch.batchId}: missing ${missing.join(", ")}`);
            console.warn(`[translateBatch] ${lastError.message}`);
        }
        catch (err) {
            lastError = err;
            console.warn(`[translateBatch] ${batch.batchId} attempt ${attempt + 1}/${TRANSLATE_BATCH_MAX_RETRIES + 1} failed: ${err?.message}`);
        }
        if (attempt < TRANSLATE_BATCH_MAX_RETRIES) {
            await new Promise((r) => setTimeout(r, TRANSLATE_BATCH_RETRY_DELAY_MS));
        }
    }
    for (let repairRound = 1; repairRound <= TRANSLATE_REPAIR_MAX_ROUNDS; repairRound++) {
        const missing = missingSegmentIds(batch, results);
        if (missing.length === 0)
            return results;
        console.warn(`[translateBatch] Repairing ${missing.length} missing segments for ${batch.batchId}`);
        const chunks = chunkIds(missing, TRANSLATE_REPAIR_CHUNK_SIZE);
        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
            const segmentIds = chunks[chunkIndex];
            const repairBatch = buildRepairBatch(batch, segmentIds, repairRound, chunkIndex + 1);
            const repairSegments = segmentIds.map((id) => segmentMap.get(id)).filter((v) => Boolean(v));
            try {
                const repaired = await translateBatchOnce(repairBatch, repairSegments, targetLanguage, glossary);
                results = { ...results, ...repaired };
            }
            catch (err) {
                lastError = err;
                console.warn(`[translateBatch] ${repairBatch.batchId} failed: ${err?.message}`);
            }
        }
    }
    const remaining = missingSegmentIds(batch, results);
    if (remaining.length === 0)
        return results;
    throw lastError ?? new Error(`translateBatch failed for ${batch.batchId}; missing ${remaining.join(", ")}`);
}
async function runWithConcurrency(items, worker, concurrency) {
    let index = 0;
    const run = async () => {
        while (index < items.length) {
            const current = items[index];
            index += 1;
            if (typeof current === "undefined")
                continue;
            await worker(current);
        }
    };
    const slots = Array.from({ length: Math.max(1, concurrency) }, () => run());
    await Promise.all(slots);
}
async function runSegmentedTranslation(sourceText, threadId, options = {}) {
    const bus = (0, agent_bus_1.getBus)(threadId);
    const sourceSegments = buildSegments(sourceText);
    const segments = await selectSegmentsForTranslation(sourceSegments, options.scopeInstruction);
    const selectedSourceText = segments.map((segment) => segment.source).join("\n\n");
    const targetLanguage = options.targetLanguage ?? detectTargetLanguage(selectedSourceText || sourceText);
    const glossary = (options.glossary ?? []).map(normalizeGlossaryEntry).filter((entry) => Boolean(entry));
    const batches = buildBatches(segments);
    const segmentMap = new Map(segments.map((s) => [s.id, s]));
    const draftSegments = {};
    const meta = segments.map((s) => ({
        id: s.id,
        order: s.order,
        type: s.type,
        source: s.source,
        pageNumber: s.pageNumber,
    }));
    bus?.emit_segment_parsed(segments.length, meta);
    let done = 0;
    const failedIds = new Set();
    const runBatch = async (batch) => {
        const results = await translateBatch(batch, segmentMap, targetLanguage, glossary);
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
        await runWithConcurrency(batches, async (batch) => await runBatch(batch), DEFAULT_CONCURRENCY);
    }
    catch (err) {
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
