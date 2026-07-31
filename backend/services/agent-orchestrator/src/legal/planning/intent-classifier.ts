import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildLegalIntentClassifierPrompt, buildLegalIntentClassifierReviewPrompt, type LegalClassifiedIntent } from "../prompts";

export interface LegalIntentClassificationResult {
    intent: LegalClassifiedIntent;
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
            { role: "assistant", content: '{"intent":"translation","isTranslation":true,"confidence":0.98,"targetLanguage":"zh","sourceScope":"inline_text"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nPlease translate the attached Chinese patent and produce a Chinese-English side-by-side version.\n\"\"\"` },
            { role: "assistant", content: '{"intent":"translation","isTranslation":true,"confidence":0.98,"targetLanguage":null,"sourceScope":"attached_files"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nLatest user request:\n请分析这份专利 OA 审查意见通知书，先给我可选的答复策略卡片，不要直接生成正式答复文件。\n\nstorage://case_abc/doc_123\n\nCurrent attached documents (1):\n1. 审查意见通知书.pdf\n\"\"\"` },
            { role: "assistant", content: '{"intent":"patent_oa_strategy","isTranslation":false,"confidence":0.97,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nLatest user request:\n给我生成答复文件\n\nPreviously available documents (1):\n1. 审查意见通知书.pdf\n\"\"\"` },
            { role: "assistant", content: '{"intent":"patent_oa_draft","isTranslation":false,"confidence":0.95,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nLatest user request:\n请根据现有材料起草一份风险评估法律意见书，并放到画布里。\n\"\"\"` },
            { role: "assistant", content: '{"intent":"document_drafting","isTranslation":false,"confidence":0.96,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nmentor是什么意思\n\nPreviously available documents (1):\n1. 审查意见通知书.pdf\n\"\"\"` },
            { role: "assistant", content: '{"intent":"other","isTranslation":false,"confidence":0.96,"targetLanguage":null,"sourceScope":"none"}' },
            { role: "user", content: `Query to classify:\n\"\"\"\nLatest user request:\n请把这一段的论证写得更严谨，并保留引证。\n\n[Canvas paragraph revision context]\n{"mode":"oa","paragraphText":"本申请具备创造性。"}\n\"\"\"` },
            { role: "assistant", content: '{"intent":"canvas_paragraph_revision","isTranslation":false,"confidence":0.98,"targetLanguage":null,"sourceScope":"none"}' },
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
                            intent: { type: "string", enum: ["translation", "patent_oa_strategy", "patent_oa_draft", "document_drafting", "canvas_paragraph_revision", "other"] },
                            isTranslation: { type: "boolean" },
                            confidence: { type: "number", minimum: 0, maximum: 1 },
                            targetLanguage: { anyOf: [{ type: "string", enum: ["zh", "en", "ja", "ko"] }, { type: "null" }] },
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
    const validIntent =
        intentValue === "translation" ||
        intentValue === "patent_oa_strategy" ||
        intentValue === "patent_oa_draft" ||
        intentValue === "document_drafting" ||
        intentValue === "canvas_paragraph_revision" ||
        intentValue === "other";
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
    const normalizedIntent: LegalClassifiedIntent = isTranslation
        ? "translation"
        : validIntent
            ? (intentValue as LegalClassifiedIntent)
            : "other";
    return {
        intent: normalizedIntent,
        isTranslation,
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
        const primary = await requestIntentClassification(
            model,
            buildLegalIntentClassifierPrompt(),
            prompt,
            "primary"
        );
        const hasConversationState =
            prompt.includes("[Session Workflow State]") ||
            prompt.includes("[Recent Conversation Context]");

        // Stateful follow-ups need a bidirectional review. The older one-way
        // review could rescue a missed workflow, but it could not reject a false
        // positive caused by a stale activeIntent after a completed Canvas task.
        if (hasConversationState) {
            try {
                const review = await requestIntentClassification(
                    model,
                    buildLegalIntentClassifierReviewPrompt(),
                    `Previous result: ${JSON.stringify(primary)}\n\nLatest user message:\n${prompt}`,
                    "review"
                );
                if (review.intent !== primary.intent) {
                    console.log(`[IntentClassifier] review_overrode_primary=${review.intent}`);
                }
                return review;
            } catch (reviewErr: any) {
                console.warn(
                    `[IntentClassifier] stateful review failed; keeping primary result: ${reviewErr?.message || reviewErr}`
                );
                return primary;
            }
        }

        if (primary.intent !== "other") {
            return primary;
        }

        if (primary.confidence >= 0.85 && !hasConversationState) {
            return primary;
        }

        try {
            const review = await requestIntentClassification(
                model,
                buildLegalIntentClassifierReviewPrompt(),
                `Previous result: ${JSON.stringify(primary)}\n\nLatest user message:\n${prompt}`,
                "review"
            );
            if (review.intent !== "other") {
                console.log(`[IntentClassifier] review_overrode_primary=${review.intent}`);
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
