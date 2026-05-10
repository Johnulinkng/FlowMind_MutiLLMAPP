import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildLegalIntentClassifierPrompt } from "../prompts";

export interface LegalIntentClassificationResult {
    intent: "translation" | "other";
    isTranslation: boolean;
    confidence: number;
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
        throw new IntentClassificationError("Empty query is not classifiable", {
            code: "INTENT_CLASSIFICATION_EMPTY_QUERY"
        });
    }

    const model = resolveModelByRole("intent");
    try {
        const response = await chatCompletion(
            model,
            [
                { role: "system", content: buildLegalIntentClassifierPrompt() },
                { role: "user", content: prompt }
            ],
            undefined,
            1024,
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
                                intent: { type: "string", enum: ["translation", "other"] },
                                isTranslation: { type: "boolean" },
                                confidence: { type: "number", minimum: 0, maximum: 1 }
                            },
                            required: ["intent", "isTranslation", "confidence"]
                        }
                    }
                }
            }
        );

        const finishReason = String(response.choices?.[0]?.finish_reason || "").toLowerCase();
        const raw = response.choices?.[0]?.message?.content;
        const parsed = typeof raw === "string" ? safeParseJson(raw) : null;

        const intentValue = String((parsed as any)?.intent ?? "").toLowerCase();
        const validIntent = intentValue === "translation" || intentValue === "other";
        const validIsTranslation = typeof (parsed as any)?.isTranslation === "boolean";
        const validConfidence = Number.isFinite(Number((parsed as any)?.confidence));
        const schemaPassed = Boolean(parsed && validIntent && validIsTranslation && validConfidence);
        console.log(
            `[IntentClassifier] model=${model} finish_reason=${finishReason || "unknown"} schema_pass=${schemaPassed}`
        );

        if (finishReason !== "stop") {
            throw new IntentClassificationError("Intent classifier did not stop normally", {
                code: "INTENT_CLASSIFICATION_FINISH_REASON_INVALID",
                finishReason
            });
        }
        if (!schemaPassed) {
            throw new IntentClassificationError("Intent classifier returned invalid payload", {
                code: "INTENT_CLASSIFICATION_SCHEMA_INVALID",
                finishReason
            });
        }

        const isTranslation = parsed!.isTranslation === true || intentValue === "translation";
        return {
            intent: isTranslation ? "translation" : "other",
            isTranslation,
            confidence: normalizeConfidence(parsed!.confidence, isTranslation ? 0.72 : 0.68),
        };
    } catch (err: any) {
        const known = err instanceof IntentClassificationError ? err : null;
        console.error(
            `[IntentClassifier] model=${model} failed code=${known?.detail?.code || "INTENT_CLASSIFICATION_EXCEPTION"} message=${err?.message || err}`
        );
        if (known) throw known;
        throw new IntentClassificationError("Intent classifier request failed", {
            code: "INTENT_CLASSIFICATION_EXCEPTION"
        });
    }
}
