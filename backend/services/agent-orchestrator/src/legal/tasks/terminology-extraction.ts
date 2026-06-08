import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildTerminologyEditExtractionPrompt, type SupportedTranslationLanguage, type TranslationTermMap } from "../prompts";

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
    confidence?: number;
    note?: string;
}

function truncate(text: string, max = 4000): string {
    const clean = String(text || "").trim();
    return clean.length <= max ? clean : `${clean.slice(0, max)}...`;
}

function parseJsonObject(raw: string): any {
    const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const first = stripped.indexOf("{");
    const last = stripped.lastIndexOf("}");
    const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;
    return JSON.parse(candidate);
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

function looksReusableTargetWording(text: string, language: SupportedTranslationLanguage): boolean {
    const clean = String(text || "").trim();
    if (!clean || clean.length > 120 || /[。！？!?；;\n\r]/.test(clean)) return false;
    if (language === "en") return looksReusableEnglishWording(clean);
    if (language === "zh") return looksChineseTerm(clean) || (looksChinese(clean) && clean.length <= 40);
    if (language === "ja") return /[\u3040-\u30ff\u3400-\u9fff]/.test(clean) && clean.length <= 60;
    if (language === "ko") return /[\uac00-\ud7af]/.test(clean) && clean.length <= 80;
    return false;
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

        const parsed = parseJsonObject(raw);
        const rows: any[] = Array.isArray(parsed?.terms) ? parsed.terms : [];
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
