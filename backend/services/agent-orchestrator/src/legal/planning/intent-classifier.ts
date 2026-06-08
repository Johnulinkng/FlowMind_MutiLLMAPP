import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildLegalIntentClassifierPrompt, buildLegalIntentClassifierReviewPrompt } from "../prompts";

export interface LegalIntentClassificationResult {
    intent: "translation" | "other";
    isTranslation: boolean;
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

async function requestIntentClassification(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    phase: "primary" | "review"
): Promise<LegalIntentClassificationResult> {
    const response = await chatCompletion(
        model,
        [
            { role: "system", content: systemPrompt },
            { role: "user", content: `Query to classify:\n\"\"\"\n请翻译附件中的两个文档，并按文件分别输出。\n\"\"\"` },
            { role: "assistant", content: '{"intent":"translation","isTranslation":true,"confidence":0.98,"targetLanguage":null,"sourceScope":"attached_files"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\n帮我看看这份合同有没有风险。\n\"\"\"` },
            { role: "assistant", content: '{"intent":"other","isTranslation":false,"confidence":0.94,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\n请把下面这段英文翻译成中文：This Agreement is governed by Singapore law.\n\"\"\"` },
            { role: "assistant", content: '{"intent":"translation","isTranslation":true,"confidence":0.98,"targetLanguage":"Chinese","sourceScope":"inline_text"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nmentor是什么意思\n\nPreviously available documents (1):\n1. 审查意见通知书.pdf\n\"\"\"` },
            { role: "assistant", content: '{"intent":"other","isTranslation":false,"confidence":0.96,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\n${userPrompt}\n\"\"\"` }
        ],
        undefined,
        4096,
        0,
        {
            responseFormat: {
                type: "json_schema",
                json_schema: {
                    name: `legal_intent_classifier_${phase}`,
                    strict: true,
                    schema: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            intent: { type: "string", enum: ["translation", "other"] },
                            isTranslation: { type: "boolean" },
                            confidence: { type: "number", minimum: 0, maximum: 1 },
                            targetLanguage: { anyOf: [{ type: "string" }, { type: "null" }] },
                            sourceScope: { type: "string", enum: ["attached_files", "inline_text", "none"] }
                        },
                        required: ["intent", "isTranslation", "confidence", "targetLanguage", "sourceScope"]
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
    const sourceScopeValue = String((parsed as any)?.sourceScope ?? "").toLowerCase();
    const validSourceScope = sourceScopeValue === "attached_files" || sourceScopeValue === "inline_text" || sourceScopeValue === "none";
    const schemaPassed = Boolean(parsed && validIntent && validIsTranslation && validConfidence && validSourceScope);
    console.log(
        `[IntentClassifier] phase=${phase} model=${model} finish_reason=${finishReason || "unknown"} schema_pass=${schemaPassed}`
    );
    console.log(`[IntentClassifier] userPrompt: ${JSON.stringify(userPrompt)}`);
    console.log(`[IntentClassifier] raw response: ${JSON.stringify(raw)}`);

    if (!schemaPassed) {
        if (finishReason !== "stop") {
            throw new IntentClassificationError(`Intent classifier did not stop normally (finishReason=${finishReason}). Raw response: ${raw}`, {
                code: "INTENT_CLASSIFICATION_FINISH_REASON_INVALID",
                finishReason,
                phase,
                raw
            });
        }
        throw new IntentClassificationError(`Intent classifier returned invalid payload. Raw response: ${raw}`, {
            code: "INTENT_CLASSIFICATION_SCHEMA_INVALID",
            finishReason,
            phase,
            raw
        });
    }

    const isTranslation = parsed!.isTranslation === true || intentValue === "translation";
    return {
        intent: isTranslation ? "translation" : "other",
        isTranslation,
        confidence: normalizeConfidence(parsed!.confidence, isTranslation ? 0.72 : 0.68),
        targetLanguage: parsed!.targetLanguage || null,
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
        const primary = await requestIntentClassification(
            model,
            buildLegalIntentClassifierPrompt(),
            prompt,
            "primary"
        );

        if (primary.isTranslation) {
            return primary;
        }

        if (primary.confidence >= 0.85) {
            return primary;
        }

        try {
            const review = await requestIntentClassification(
                model,
                buildLegalIntentClassifierReviewPrompt(),
                `Previous result: ${JSON.stringify(primary)}\n\nLatest user message:\n${prompt}`,
                "review"
            );
            if (review.isTranslation) {
                console.log("[IntentClassifier] review_overrode_primary=translation");
                return review;
            }
        } catch (reviewErr: any) {
            console.warn(
                `[IntentClassifier] review failed after primary other; keeping primary result: ${reviewErr?.message || reviewErr}`
            );
        }

        return primary;
    } catch (err: any) {
        const known = err instanceof IntentClassificationError ? err : null;
        console.error(
            `[IntentClassifier] model=${model} failed code=${known?.detail?.code || "INTENT_CLASSIFICATION_EXCEPTION"} message=${err?.message || err}`
        );
        console.warn("[IntentClassifier] Falling back to default intent 'other' to prevent crashing user chat.");
        return {
            intent: "other",
            isTranslation: false,
            confidence: 0.5,
            sourceScope: "none"
        };
    }
}
