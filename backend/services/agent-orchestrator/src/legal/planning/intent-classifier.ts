import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildLegalIntentClassifierPrompt, type LegalClassifiedIntent } from "../prompts";

export interface LegalIntentClassificationResult {
    intent: LegalClassifiedIntent;
    confidence: number;
    targetLanguage?: string | null;
    sourceScope?: "attached_files" | "inline_text" | "none";
}

export class IntentClassificationError extends Error {
    constructor(message: string, public readonly detail: Record<string, unknown> = {}) {
        super(message);
        this.name = "IntentClassificationError";
    }
}

function safeParseJson(raw: string): any {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function normalizeConfidence(value: unknown, fallback: number): number {
    const confidence = Number(value);
    if (!Number.isFinite(confidence)) return fallback;
    return Math.min(1, Math.max(0, confidence));
}

function normalizeTargetLanguage(value: unknown): "zh" | "en" | "ja" | "ko" | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim().toLowerCase();
    if (["zh", "chinese", "cn", "\u4e2d\u6587", "\u6c49\u8bed", "\u6f22\u8a9e"].includes(normalized)) return "zh";
    if (["en", "english", "us", "uk", "\u82f1\u6587", "\u82f1\u8bed", "\u82f1\u8a9e"].includes(normalized)) return "en";
    if (["ja", "jp", "japanese", "\u65e5\u6587", "\u65e5\u8bed", "\u65e5\u8a9e"].includes(normalized)) return "ja";
    if (["ko", "kr", "korean", "\u97e9\u6587", "\u97e9\u8bed", "\u97d3\u8a9e"].includes(normalized)) return "ko";
    return null;
}

async function requestIntentClassification(
    model: string,
    systemPrompt: string,
    userPrompt: string,
): Promise<LegalIntentClassificationResult> {
    const response = await chatCompletion(
        model,
        [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
        ],
        undefined,
        4096,
        0,
        {
            responseFormat: {
                type: "json_schema",
                json_schema: {
                    name: "legal_intent_classifier",
                    strict: true,
                    schema: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            intent: { type: "string", enum: ["translation", "patent_oa_strategy", "patent_oa_draft", "document_drafting", "canvas_paragraph_revision", "other"] },
                            confidence: { type: "number", minimum: 0, maximum: 1 },
                            targetLanguage: { anyOf: [{ type: "string", enum: ["zh", "en", "ja", "ko"] }, { type: "null" }] },
                            sourceScope: { type: "string", enum: ["attached_files", "inline_text", "none"] }
                        },
                        required: ["intent", "confidence", "targetLanguage", "sourceScope"]
                    }
                }
            }
        }
    );

    const finishReason = String(response.choices?.[0]?.finish_reason || "").toLowerCase();
    const raw = response.choices?.[0]?.message?.content;
    const parsed = typeof raw === "string" ? safeParseJson(raw) : null;

    const intentValue = String((parsed as any)?.intent ?? "").toLowerCase();
    const validIntent =
        intentValue === "translation" ||
        intentValue === "patent_oa_strategy" ||
        intentValue === "patent_oa_draft" ||
        intentValue === "document_drafting" ||
        intentValue === "canvas_paragraph_revision" ||
        intentValue === "other";
    const validConfidence = Number.isFinite(Number((parsed as any)?.confidence));
    const sourceScopeValue = String((parsed as any)?.sourceScope ?? "").toLowerCase();
    const validSourceScope = sourceScopeValue === "attached_files" || sourceScopeValue === "inline_text" || sourceScopeValue === "none";
    const schemaPassed = Boolean(parsed && validIntent && validConfidence && validSourceScope);
    console.log(
        `[IntentClassifier] phase=single model=${model} finish_reason=${finishReason || "unknown"} schema_pass=${schemaPassed}`
    );
    console.log(`[IntentClassifier] userPrompt: ${JSON.stringify(userPrompt)}`);
    console.log(`[IntentClassifier] raw response: ${JSON.stringify(raw)}`);

    if (!schemaPassed) {
        if (finishReason !== "stop") {
            throw new IntentClassificationError(`Intent classifier did not stop normally (finishReason=${finishReason}). Raw response: ${raw}`, {
                code: "INTENT_CLASSIFICATION_FINISH_REASON_INVALID",
                finishReason,
                phase: "single",
                raw
            });
        }
        throw new IntentClassificationError(`Intent classifier returned invalid payload. Raw response: ${raw}`, {
            code: "INTENT_CLASSIFICATION_SCHEMA_INVALID",
            finishReason,
            phase: "single",
            raw
        });
    }

    const normalizedIntent = intentValue as LegalClassifiedIntent;
    const isTranslation = normalizedIntent === "translation";
    return {
        intent: normalizedIntent,
        confidence: normalizeConfidence(parsed!.confidence, isTranslation ? 0.72 : 0.68),
        targetLanguage: normalizeTargetLanguage(parsed!.targetLanguage),
        sourceScope: isTranslation ? sourceScopeValue as LegalIntentClassificationResult["sourceScope"] : "none",
    };
}

export async function classifyLegalIntent(query: string): Promise<LegalIntentClassificationResult> {
    const prompt = query.trim();
    if (!prompt) {
        throw new IntentClassificationError("Empty query is not classifiable", {
            code: "INTENT_CLASSIFICATION_EMPTY_QUERY"
        });
    }

    const model = resolveModelByRole("intent");
    try {
        return await requestIntentClassification(
            model,
            buildLegalIntentClassifierPrompt(),
            prompt,
        );
    } catch (err: any) {
        const known = err instanceof IntentClassificationError ? err : null;
        console.error(
            `[IntentClassifier] model=${model} failed code=${known?.detail?.code || "INTENT_CLASSIFICATION_EXCEPTION"} message=${err?.message || err}`
        );
        console.warn("[IntentClassifier] Falling back to default intent 'other' to prevent crashing user chat.");
        return {
            intent: "other",
            confidence: 0.5,
            sourceScope: "none"
        };
    }
}
