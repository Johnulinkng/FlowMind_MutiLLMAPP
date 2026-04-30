import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";

export interface LegalIntentClassificationResult {
    intent: "translation" | "other";
    isTranslation: boolean;
    confidence: number;
}

const INTENT_CLASSIFIER_PROMPT = `You are an intent classifier for legal chat.
Classify whether the user is requesting translation work.
Return ONLY valid JSON with schema:
{"intent":"translation"|"other","isTranslation":boolean,"confidence":number}
Rules:
- translation: user asks to translate document/text or produce bilingual output.
- other: everything else.
- confidence must be between 0 and 1.`;

const TRANSLATION_KEYWORDS = ["翻译", "translate", "translation", "双语", "bilingual"];

function keywordFallback(query: string): LegalIntentClassificationResult {
    const lower = query.toLowerCase();
    const isTranslation = TRANSLATION_KEYWORDS.some(keyword => lower.includes(keyword.toLowerCase()));
    return {
        intent: isTranslation ? "translation" : "other",
        isTranslation,
        confidence: isTranslation ? 0.55 : 0.45,
    };
}

function safeParseJson(raw: string): any {
    try {
        return JSON.parse(raw);
    } catch {
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) return null;
        try {
            return JSON.parse(match[0]);
        } catch {
            return null;
        }
    }
}

function normalizeConfidence(value: unknown, fallback: number): number {
    const confidence = Number(value);
    if (!Number.isFinite(confidence)) return fallback;
    return Math.min(1, Math.max(0, confidence));
}

export async function classifyLegalIntent(query: string): Promise<LegalIntentClassificationResult> {
    const prompt = query.trim();
    if (!prompt) {
        return { intent: "other", isTranslation: false, confidence: 0.5 };
    }

    try {
        const response = await chatCompletion(
            resolveModelByRole("supervisor"),
            [
                { role: "system", content: INTENT_CLASSIFIER_PROMPT },
                { role: "user", content: prompt }
            ],
            undefined,
            120
        );

        const raw = response.choices?.[0]?.message?.content;
        const parsed = typeof raw === "string" ? safeParseJson(raw) : null;
        if (!parsed || typeof parsed !== "object") {
            return keywordFallback(prompt);
        }

        const intentValue = String(parsed.intent ?? "").toLowerCase();
        const declaredTranslation = parsed.isTranslation === true;
        const isTranslation = declaredTranslation || intentValue.includes("translation");

        return {
            intent: isTranslation ? "translation" : "other",
            isTranslation,
            confidence: normalizeConfidence(parsed.confidence, isTranslation ? 0.72 : 0.68),
        };
    } catch {
        return keywordFallback(prompt);
    }
}
