import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildSourceTerminologyExtractionPrompt, buildTerminologyEditExtractionPrompt, type SupportedTranslationLanguage, type TranslationTermMap } from "../prompts";

export interface TerminologyEditExtractionRequest {
    sourceParagraph: string;
    originalTarget: string;
    revisedTarget: string;
    edits?: { before: string; after: string }[];
    sourceLanguage?: SupportedTranslationLanguage | string;
    targetLanguage?: SupportedTranslationLanguage | string;
}

export interface TerminologyEditTermCandidate {
    terms: TranslationTermMap;
    sourceLanguage: SupportedTranslationLanguage;
    targetLanguage: SupportedTranslationLanguage;
    sourceTerm: string;
    targetTerm: string;
    previousTarget?: string;
    zh?: string;
    en?: string;
    ja?: string;
    ko?: string;
    previousEn?: string;
    domain?: string;
    confidence?: number;
    note?: string;
}

export interface SourceTerminologyExtractionRequest {
    sourceText: string;
    sourceLanguage?: SupportedTranslationLanguage | string;
    targetLanguage?: SupportedTranslationLanguage | string;
    existingTerminology?: Array<{
        terms?: TranslationTermMap;
        zh?: string;
        en?: string;
        ja?: string;
        ko?: string;
    }>;
    maxTerms?: number;
}

export interface SourceTerminologyCandidate extends TerminologyEditTermCandidate {
    frequency?: number;
    context?: string;
    reason?: string;
}

const CONDITIONAL_LEGAL_WORDS = new Set([
    "包括", "包含", "其中", "可以", "能够", "用于", "设置", "配置", "所述", "该", "本发明",
    "include", "includes", "including", "comprise", "comprises", "comprising", "consist", "wherein",
    "whereby", "configured", "adapted", "may", "can", "said", "the", "a", "an",
]);

const COMMON_PATENT_ZH_EN_TERMS: Record<string, string> = {
    "权利要求": "claim",
    "权利要求书": "claims",
    "说明书": "specification",
    "实施例": "embodiment",
    "技术领域": "technical field",
    "背景技术": "background art",
    "发明内容": "summary of the invention",
    "附图说明": "brief description of the drawings",
    "具体实施方式": "detailed description",
    "通信装置": "communication apparatus",
    "处理器": "processor",
    "存储介质": "storage medium",
    "计算机可读存储介质": "computer-readable storage medium",
    "服务器": "server",
    "控制信息": "control information",
    "反馈信息": "feedback information",
    "二氧化碳": "carbon dioxide",
    "聚合物": "polymer",
    "组合物": "composition",
    "现有技术": "prior art",
    "技术问题": "technical problem",
};

function truncate(text: string, max = 4000): string {
    const clean = String(text || "").trim();
    return clean.length <= max ? clean : `${clean.slice(0, max)}...`;
}

function termKey(language: SupportedTranslationLanguage, term: string): string {
    return `${language}:${String(term || "").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

import { parseJsonObject } from "../utils/json";

// Salvage complete term objects from possibly-truncated/malformed JSON. Small or
// rate-limited models often cut off mid-array, which makes JSON.parse fail and
// drops every candidate. Here we scan brace-balanced objects and keep the ones
// that already parse and look like a term, ignoring the truncated tail.
function salvageTermObjects(raw: string): any[] {
    const text = raw.replace(/```json/gi, "").replace(/```/g, "");
    const objects: any[] = [];
    const stack: number[] = [];
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") stack.push(i);
        else if (ch === "}") {
            const start = stack.pop();
            if (start === undefined) continue;
            try {
                const obj = JSON.parse(text.slice(start, i + 1));
                // Skip the wrapper object ({ "terms": [...] }); keep real term entries.
                if (obj && typeof obj === "object" && !Array.isArray((obj as any).terms)
                    && ((obj as any).sourceTerm || (obj as any).targetTerm || (obj as any).zh || (obj as any).en)) {
                    objects.push(obj);
                }
            } catch {
                // Incomplete/invalid object; skip it.
            }
        }
    }
    return objects;
}

// Parse the term rows from an LLM response, tolerating truncated/malformed JSON.
function extractTermRows(raw: string): any[] {
    try {
        const parsed = parseJsonObject(raw);
        if (Array.isArray(parsed?.terms)) return parsed.terms;
    } catch {
        // Fall through to salvage below.
    }
    return salvageTermObjects(raw);
}

function normalizeLanguage(value: unknown): SupportedTranslationLanguage | null {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return null;
    if (["zh", "cn", "chinese", "中文", "汉语"].includes(raw)) return "zh";
    if (["en", "english", "英文", "英语"].includes(raw)) return "en";
    if (["ja", "jp", "japanese", "日文", "日语", "日本語"].includes(raw)) return "ja";
    if (["ko", "kr", "korean", "韩文", "韩语", "한국어"].includes(raw)) return "ko";
    return null;
}

function termPairKey(
    sourceLanguage: SupportedTranslationLanguage,
    sourceTerm: string,
    targetLanguage: SupportedTranslationLanguage,
    targetTerm: string
): string {
    return `${termKey(sourceLanguage, sourceTerm)}\u0000${termKey(targetLanguage, targetTerm)}`;
}

function existingTermPairs(existingTerminology: SourceTerminologyExtractionRequest["existingTerminology"] = []): Set<string> {
    const keys = new Set<string>();
    for (const item of existingTerminology) {
        const terms: TranslationTermMap = {
            zh: String(item?.terms?.zh ?? item?.zh ?? "").trim(),
            en: String(item?.terms?.en ?? item?.en ?? "").trim(),
            ja: String(item?.terms?.ja ?? item?.ja ?? "").trim(),
            ko: String(item?.terms?.ko ?? item?.ko ?? "").trim(),
        };
        const languages = ["zh", "en", "ja", "ko"] as const;
        for (const sourceLanguage of languages) {
            for (const targetLanguage of languages) {
                if (sourceLanguage === targetLanguage) continue;
                const sourceTerm = terms[sourceLanguage];
                const targetTerm = terms[targetLanguage];
                if (sourceTerm && targetTerm) {
                    keys.add(termPairKey(sourceLanguage, sourceTerm, targetLanguage, targetTerm));
                }
            }
        }
    }
    return keys;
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

function languageTerm(value: any, lang: SupportedTranslationLanguage): string {
    return String(value?.terms?.[lang] ?? value?.[lang] ?? "").trim();
}

function normalizeCandidate(
    value: any,
    fallbackSourceLanguage: SupportedTranslationLanguage,
    fallbackTargetLanguage: SupportedTranslationLanguage
): TerminologyEditTermCandidate | null {
    const sourceLanguage = normalizeLanguage(value?.sourceLanguage) ?? fallbackSourceLanguage;
    const targetLanguage = normalizeLanguage(value?.targetLanguage) ?? fallbackTargetLanguage;
    const terms: TranslationTermMap = {
        zh: languageTerm(value, "zh"),
        en: languageTerm(value, "en"),
        ja: languageTerm(value, "ja"),
        ko: languageTerm(value, "ko"),
    };
    const sourceTerm = String(value?.sourceTerm ?? terms[sourceLanguage] ?? "").trim();
    const targetTerm = String(value?.targetTerm ?? terms[targetLanguage] ?? "").trim();
    if (sourceTerm) terms[sourceLanguage] = sourceTerm;
    if (targetTerm) terms[targetLanguage] = targetTerm;

    const cleanedTerms = Object.fromEntries(Object.entries(terms).filter(([, term]) => String(term || "").trim())) as TranslationTermMap;
    if (!sourceTerm || !targetTerm) return null;
    if (!looksReusableSourceTerm(sourceTerm, sourceLanguage) || !looksReusableTargetWording(targetTerm, targetLanguage)) return null;

    const confidence = Number(value?.confidence);
    const domain = String(value?.domain || "").trim().slice(0, 40);
    return {
        terms: cleanedTerms,
        sourceLanguage,
        targetLanguage,
        sourceTerm,
        targetTerm,
        ...(cleanedTerms.zh ? { zh: cleanedTerms.zh } : {}),
        ...(cleanedTerms.en ? { en: cleanedTerms.en } : {}),
        ...(cleanedTerms.ja ? { ja: cleanedTerms.ja } : {}),
        ...(cleanedTerms.ko ? { ko: cleanedTerms.ko } : {}),
        ...(typeof value?.previousTarget === "string" && value.previousTarget.trim()
            ? { previousTarget: value.previousTarget.trim() }
            : {}),
        ...(typeof value?.previousEn === "string" && value.previousEn.trim()
            ? { previousEn: value.previousEn.trim() }
            : targetLanguage === "en" && typeof value?.previousTarget === "string" && value.previousTarget.trim()
                ? { previousEn: value.previousTarget.trim() }
                : {}),
        ...(domain ? { domain } : {}),
        ...(Number.isFinite(confidence) ? { confidence: Math.max(0, Math.min(1, confidence)) } : {}),
        ...(typeof value?.note === "string" && value.note.trim() ? { note: value.note.trim() } : {}),
    };
}

function looksChinese(text: string): boolean {
    return /[\u3400-\u9fff]/.test(text);
}

function looksEnglishTerm(text: string): boolean {
    return /[A-Za-z]/.test(text) && text.length <= 120;
}

function looksChineseTerm(text: string): boolean {
    const clean = String(text || "").trim();
    if (!looksChinese(clean)) return false;
    if (clean.length === 0 || clean.length > 16) return false;
    if (/[。！？!?；;\n\r]/.test(clean)) return false;
    return true;
}

function looksReusableEnglishWording(text: string): boolean {
    const clean = String(text || "").trim();
    if (!looksEnglishTerm(clean)) return false;
    const words = clean.toLowerCase().match(/[a-z]+/g) ?? [];
    if (words.length === 0) return false;
    const functionWords = new Set([
        "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "if", "in", "into", "is", "of", "on",
        "or", "per", "than", "that", "the", "then", "to", "was", "were", "when", "where", "which", "with",
        "according", "based", "following", "pursuant", "said", "such",
    ]);
    return words.some((word) => !functionWords.has(word));
}

function looksReusableSourceTerm(text: string, language: SupportedTranslationLanguage): boolean {
    const clean = String(text || "").trim();
    if (!clean || clean.length > 120 || /[。！？!?；;\n\r]/.test(clean)) return false;
    if (language === "zh") return looksChineseTerm(clean);
    if (language === "en") return looksReusableEnglishWording(clean);
    if (language === "ja") return /[\u3040-\u30ff\u3400-\u9fff]/.test(clean) && clean.length <= 40;
    if (language === "ko") return /[\uac00-\ud7af]/.test(clean) && clean.length <= 60;
    return false;
}

function isConditionalLegalWord(text: string): boolean {
    const normalized = String(text || "").trim().toLowerCase().replace(/\s+/g, " ");
    return CONDITIONAL_LEGAL_WORDS.has(normalized);
}

function looksReusableTargetWording(text: string, language: SupportedTranslationLanguage): boolean {
    const clean = String(text || "").trim();
    if (!clean || clean.length > 120 || /[。！？!?；;\n\r]/.test(clean)) return false;
    if (language === "en") return looksReusableEnglishWording(clean);
    if (language === "zh") return looksChineseTerm(clean) || (looksChinese(clean) && clean.length <= 40);
    if (language === "ja") return /[\u3040-\u30ff\u3400-\u9fff]/.test(clean) && clean.length <= 60;
    if (language === "ko") return /[\uac00-\ud7af]/.test(clean) && clean.length <= 80;
    return false;
}

function normalizeSourceCandidate(
    value: any,
    fallbackSourceLanguage: SupportedTranslationLanguage,
    fallbackTargetLanguage: SupportedTranslationLanguage,
    existingPairs: Set<string>
): SourceTerminologyCandidate | null {
    const base = normalizeCandidate(value, fallbackSourceLanguage, fallbackTargetLanguage);
    if (!base) return null;
    if (isConditionalLegalWord(base.sourceTerm) || isConditionalLegalWord(base.targetTerm)) return null;
    if (existingPairs.has(termPairKey(base.sourceLanguage, base.sourceTerm, base.targetLanguage, base.targetTerm))) return null;

    const frequency = Number(value?.frequency);
    return {
        ...base,
        ...(Number.isFinite(frequency) ? { frequency: Math.max(1, Math.min(999, Math.round(frequency))) } : {}),
        ...(typeof value?.context === "string" && value.context.trim()
            ? { context: truncate(value.context, 180) }
            : {}),
        ...(typeof value?.reason === "string" && value.reason.trim()
            ? { reason: truncate(value.reason, 160) }
            : {}),
    };
}

function countOccurrences(text: string, term: string): number {
    const source = String(text || "");
    const needle = String(term || "").trim();
    if (!source || !needle) return 0;
    let count = 0;
    let index = source.indexOf(needle);
    while (index >= 0) {
        count += 1;
        index = source.indexOf(needle, index + needle.length);
    }
    return count;
}

function contextSnippet(text: string, term: string): string {
    const source = String(text || "");
    const index = source.indexOf(term);
    if (index < 0) return "";
    const start = Math.max(0, index - 36);
    const end = Math.min(source.length, index + term.length + 36);
    return source.slice(start, end).replace(/\s+/g, " ").trim();
}

function fallbackTermsFromSource(
    sourceText: string,
    sourceLanguage: SupportedTranslationLanguage,
    targetLanguage: SupportedTranslationLanguage,
    existingPairs: Set<string>,
    maxTerms: number
): SourceTerminologyCandidate[] {
    if (sourceLanguage !== "zh" || targetLanguage !== "en") return [];

    const terms: SourceTerminologyCandidate[] = [];
    for (const [zh, en] of Object.entries(COMMON_PATENT_ZH_EN_TERMS)) {
        const frequency = countOccurrences(sourceText, zh);
        if (frequency <= 0) continue;
        if (existingPairs.has(termPairKey("zh", zh, "en", en))) continue;
        terms.push({
            terms: { zh, en },
            sourceLanguage: "zh",
            targetLanguage: "en",
            sourceTerm: zh,
            targetTerm: en,
            zh,
            en,
            confidence: 0.72,
            frequency,
            context: contextSnippet(sourceText, zh),
            reason: "命中内置专利常见术语，建议确认后入库。",
        });
    }

    return terms
        .sort((a, b) => (b.frequency ?? 0) - (a.frequency ?? 0))
        .slice(0, maxTerms);
}

export function fallbackTermsFromDiff(
    sourceParagraph: string,
    edits: { before: string; after: string }[],
    sourceLanguage: SupportedTranslationLanguage = detectTextLanguage(sourceParagraph),
    targetLanguage: SupportedTranslationLanguage = "en"
): TerminologyEditTermCandidate[] {
    const terms: TerminologyEditTermCandidate[] = [];
    const fallbackSource = looksReusableSourceTerm(sourceParagraph, sourceLanguage) ? sourceParagraph.trim() : "";
    const seen = new Set<string>();

    for (const edit of edits) {
        const before = String(edit.before || "").trim();
        const after = String(edit.after || "").trim();
        if (!after || before === after) continue;
        if (!looksReusableTargetWording(after, targetLanguage)) continue;

        const sourceTerm = looksReusableSourceTerm(before, sourceLanguage) ? before : fallbackSource;
        if (!sourceTerm) continue;

        const key = `${sourceLanguage}:${sourceTerm}\u0000${targetLanguage}:${after}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const termMap: TranslationTermMap = {
            [sourceLanguage]: sourceTerm,
            [targetLanguage]: after,
        };
        terms.push({
            terms: termMap,
            sourceLanguage,
            targetLanguage,
            sourceTerm,
            targetTerm: after,
            ...(termMap.zh ? { zh: termMap.zh } : {}),
            ...(termMap.en ? { en: termMap.en } : {}),
            ...(termMap.ja ? { ja: termMap.ja } : {}),
            ...(termMap.ko ? { ko: termMap.ko } : {}),
            ...(before && before !== after ? { previousTarget: before } : {}),
            ...(targetLanguage === "en" && before && before !== after ? { previousEn: before } : {}),
            confidence: 0.45,
            note: "由段落修改自动兜底提取，请确认后保存。",
        });
    }

    return terms.slice(0, 3);
}

export async function extractTerminologyFromEdit(
    payload: TerminologyEditExtractionRequest
): Promise<{ terms: TerminologyEditTermCandidate[] }> {
    console.log(`[TerminologyExtraction] Received request for source: ${payload.sourceParagraph.substring(0, 30)}...`);
    const sourceParagraph = truncate(payload.sourceParagraph);
    const originalTarget = truncate(payload.originalTarget);
    const revisedTarget = truncate(payload.revisedTarget);
    const sourceLanguage = normalizeLanguage(payload.sourceLanguage) ?? detectTextLanguage(sourceParagraph);
    const targetLanguage = normalizeLanguage(payload.targetLanguage) ?? detectTextLanguage(revisedTarget || originalTarget);
    const edits = Array.isArray(payload.edits)
        ? payload.edits.slice(0, 20).map((edit) => ({
            before: truncate(edit.before, 240),
            after: truncate(edit.after, 240),
        }))
        : [];

    if (!sourceParagraph || !originalTarget || !revisedTarget || originalTarget === revisedTarget) {
        console.log(`[TerminologyExtraction] Skipping request due to missing/identical inputs`);
        return { terms: [] };
    }

    try {
        console.log(`[TerminologyExtraction] Calling LLM with model: ${resolveModelByRole("extraction")}`);
        const response = await chatCompletion(
            resolveModelByRole("extraction"),
            [
                { role: "system", content: buildTerminologyEditExtractionPrompt() },
                {
                    role: "user",
                    content: JSON.stringify({
                        sourceParagraph,
                        originalTarget,
                        revisedTarget,
                        edits,
                        sourceLanguage,
                        targetLanguage,
                    }),
                },
            ],
            undefined,
            2048,
            0
        );
        const raw = response.choices[0]?.message?.content;
        if (typeof raw !== "string" || !raw.trim()) {
            return { terms: fallbackTermsFromDiff(sourceParagraph, edits, sourceLanguage, targetLanguage) };
        }

        const rows = extractTermRows(raw);
        const terms = rows
            .map((row) => normalizeCandidate(row, sourceLanguage, targetLanguage))
            .filter((term): term is TerminologyEditTermCandidate => Boolean(term))
            .slice(0, 5);
        return { terms };
    } catch (err: any) {
        console.warn(`[TerminologyExtraction] failed: ${err?.message || err}`);
        return { terms: fallbackTermsFromDiff(sourceParagraph, edits, sourceLanguage, targetLanguage) };
    }
}

async function extractTerminologyFromSourceChunk(
    payload: SourceTerminologyExtractionRequest
): Promise<{ terms: SourceTerminologyCandidate[] }> {
    const sourceText = truncate(payload.sourceText, 12000);
    const sourceLanguage = normalizeLanguage(payload.sourceLanguage) ?? detectTextLanguage(sourceText);
    const targetLanguage = normalizeLanguage(payload.targetLanguage) ?? (sourceLanguage === "zh" ? "en" : "zh");
    const maxTerms = Math.max(3, Math.min(50, Number(payload.maxTerms) || 20));
    const existingPairs = existingTermPairs(payload.existingTerminology);

    if (!sourceText.trim()) {
        return { terms: [] };
    }

    try {
        const relevantExistingTerminology = (payload.existingTerminology ?? []).filter((term) => {
            const zh = String(term.terms?.zh ?? term.zh ?? "").trim();
            const en = String(term.terms?.en ?? term.en ?? "").trim();
            const ja = String(term.terms?.ja ?? term.ja ?? "").trim();
            const ko = String(term.terms?.ko ?? term.ko ?? "").trim();
            return (zh && sourceText.includes(zh)) || 
                   (en && sourceText.includes(en)) || 
                   (ja && sourceText.includes(ja)) || 
                   (ko && sourceText.includes(ko));
        });

        console.log(`[SourceTerminologyExtraction] Calling LLM with model: ${resolveModelByRole("extraction")}. Filtered existing terms: ${relevantExistingTerminology.length}/${(payload.existingTerminology ?? []).length}`);
        const response = await chatCompletion(
            resolveModelByRole("extraction"),
            [
                { role: "system", content: buildSourceTerminologyExtractionPrompt() },
                {
                    role: "user",
                    content: JSON.stringify({
                        sourceLanguage,
                        targetLanguage,
                        existingTerminology: relevantExistingTerminology,
                        maxTerms,
                        sourceText,
                    }),
                },
            ],
            undefined,
            4096,
            0
        );
        const raw = response.choices[0]?.message?.content;
        if (typeof raw !== "string" || !raw.trim()) {
            const fallbackTerms = fallbackTermsFromSource(sourceText, sourceLanguage, targetLanguage, existingPairs, maxTerms);
            console.log(`[SourceTerminologyExtraction] Returning ${fallbackTerms.length} fallback terms`);
            return { terms: fallbackTerms };
        }

        const rows = extractTermRows(raw);
        const seen = new Set<string>();
        const terms = rows
            .map((row) => normalizeSourceCandidate(row, sourceLanguage, targetLanguage, existingPairs))
            .filter((term): term is SourceTerminologyCandidate => Boolean(term))
            .filter((term) => {
                const key = termPairKey(term.sourceLanguage, term.sourceTerm, term.targetLanguage, term.targetTerm);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            })
            .slice(0, maxTerms);

        if (terms.length > 0) {
            console.log(`[SourceTerminologyExtraction] Returning ${terms.length} LLM terms`);
            return { terms };
        }
        const fallbackTerms = fallbackTermsFromSource(sourceText, sourceLanguage, targetLanguage, existingPairs, maxTerms);
        console.log(`[SourceTerminologyExtraction] Returning ${fallbackTerms.length} fallback terms after empty LLM result`);
        return { terms: fallbackTerms };
    } catch (err: any) {
        console.warn(`[SourceTerminologyExtraction] failed: ${err?.message || err}`);
        const fallbackTerms = fallbackTermsFromSource(sourceText, sourceLanguage, targetLanguage, existingPairs, maxTerms);
        console.log(`[SourceTerminologyExtraction] Returning ${fallbackTerms.length} fallback terms after failure`);
        return { terms: fallbackTerms };
    }
}

export async function extractTerminologyFromSource(
    payload: SourceTerminologyExtractionRequest
): Promise<{ terms: SourceTerminologyCandidate[]; scannedCharacters: number; chunkCount: number }> {
    const sourceText = String(payload.sourceText || "");
    if (!sourceText.trim()) return { terms: [], scannedCharacters: 0, chunkCount: 0 };

    const chunkSize = 12_000;
    const overlap = 500;
    const chunks: string[] = [];
    for (let start = 0; start < sourceText.length; start += chunkSize - overlap) {
        chunks.push(sourceText.slice(start, start + chunkSize));
        if (start + chunkSize >= sourceText.length) break;
    }

    const collected: SourceTerminologyCandidate[] = [];
    for (let index = 0; index < chunks.length; index += 1) {
        const result = await extractTerminologyFromSourceChunk({
            ...payload,
            sourceText: chunks[index]!,
            maxTerms: Math.min(12, Math.max(3, Number(payload.maxTerms) || 20)),
        });
        collected.push(...result.terms);
    }

    const seen = new Set<string>();
    const terms = collected
        .sort((left, right) => Number(right.confidence || 0) - Number(left.confidence || 0))
        .filter(term => {
            const key = termPairKey(term.sourceLanguage, term.sourceTerm, term.targetLanguage, term.targetTerm);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, Math.max(3, Math.min(50, Number(payload.maxTerms) || 20)));

    return {
        terms,
        scannedCharacters: sourceText.length,
        chunkCount: chunks.length,
    };
}
