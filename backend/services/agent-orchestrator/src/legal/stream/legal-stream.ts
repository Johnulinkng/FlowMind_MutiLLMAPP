import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { LEGAL_PROMPT_VERSION, buildCanvasParagraphRevisionPrompt, buildInlineTranslationSourceExtractionPrompt, buildMissingTranslationSourceReplyPrompt, buildOaDraftCompletionReplyPrompt, buildTranslationCompletionReplyPrompt, buildUnifiedAgentPrompt, buildOaAnalysisPrompt, buildOaStrategyPlannerPrompt, buildOaStrategyFallbackPrompt, buildOaDraftInstructionPrompt } from "../prompts";
import type { LegalClassifiedIntent, PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";
import { chatCompletion, chatCompletionStream } from "../llm/client";
import { triggerTranslationQA } from "../tasks/translation-qa";
import { buildTranslationCompletionReport, deriveTranslationDocumentTitle, type TranslationCompletionReport } from "../tasks/translation-report";
import { finishExecution, isExecutionCancelled, throwIfExecutionCancelled } from "./cancellation";
import type { TranslationLayoutDocument } from "@flowmind/contracts";

// Tools
import { search_laws, search_cases, search_patents, write_canvas_artifacts, read_file, translate_document, draft_oa_reply, fetch_prior_art, propose_oa_strategies, read_document_section, read_canvas_draft } from "../tools";
import { TodoListMiddleware, FilesystemMiddleware } from "../middleware";

const UNIFIED_READ_TOOLS = [search_laws, search_cases, search_patents, read_file, fetch_prior_art, read_document_section, read_canvas_draft];

export function selectUnifiedAgentTools(intent?: LegalClassifiedIntent) {
    return intent === "document_drafting"
        ? [...UNIFIED_READ_TOOLS, write_canvas_artifacts]
        : [...UNIFIED_READ_TOOLS];
}

let didLogModelRouting = false;
const EXACT_LAYOUT_HANDOFF_TIMEOUT_MS = Math.max(
    0,
    Number(process.env.EXACT_LAYOUT_HANDOFF_TIMEOUT_MS || 3000),
);
const EXACT_LAYOUT_HANDOFF_POLL_MS = Math.max(
    50,
    Number(process.env.EXACT_LAYOUT_HANDOFF_POLL_MS || 200),
);

class ExactLayoutHandoffError extends Error {}

type TranslationTargetLanguage = "zh" | "en" | "ja" | "ko";

type TranslationSource = {
    id: string;
    title: string;
    text: string;
    docId?: string;
    parseMode?: "default" | "exact";
    targetLanguage?: TranslationTargetLanguage;
    layout?: TranslationLayoutDocument;
};

export function resolveOaCoverageStatus(promptContext?: PromptContext): "success" | "degraded" | "failed" | undefined {
    const coverage = promptContext?.oaCoverageManifest;
    if (!coverage || typeof coverage !== "object") return undefined;
    const status = String((coverage as Record<string, unknown>).status || "");
    const readableDocumentCount = Number((coverage as Record<string, unknown>).readableDocumentCount);
    if (status === "failed" || readableDocumentCount === 0) return "failed";
    if (status === "degraded") return "degraded";
    if (status === "success") return "success";
    return undefined;
}

import { parseJsonObject } from "../utils/json";

export function normalizeTargetLanguage(value: unknown): TranslationTargetLanguage | undefined {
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

function safeTranslationId(value: string, fallback: string): string {
    const cleaned = value.trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
    return cleaned || fallback;
}

function stripInlineDocumentLabel(block: string): string {
    return block.replace(/^\[[^\]\r\n]{1,200}\]\s*\r?\n/, "").trim();
}

function inlineDocumentTitle(block: string, index: number): string {
    const label = block.match(/^\[([^\]\r\n]{1,200})\]/)?.[1]?.trim();
    if (!label) return `Document ${index + 1}`;
    const colonIndex = Math.max(label.lastIndexOf(":"), label.lastIndexOf("："));
    const title = colonIndex >= 0 ? label.slice(colonIndex + 1).trim() : label;
    return title || `Document ${index + 1}`;
}

function sourcesFromInlineBlocks(promptContext?: PromptContext): TranslationSource[] {
    const blocks = promptContext?.inlineDocumentBlocks ?? [];
    const targetLanguage = normalizeTargetLanguage(promptContext?.translationTargetLanguage);
    return blocks
        .map((block, index): TranslationSource | null => {
            const raw = String(block || "");
            const text = stripInlineDocumentLabel(raw);
            if (!text.trim()) return null;
            const docId = promptContext?.attachmentDocIds?.[index];
            return {
                id: safeTranslationId(docId || `inline_${index + 1}`, `inline_${index + 1}`),
                title: inlineDocumentTitle(raw, index),
                text,
                docId,
                parseMode: docId ? promptContext?.translationSourceParseModeByDocId?.[docId] : undefined,
                targetLanguage,
            } satisfies TranslationSource;
        })
        .filter((source): source is TranslationSource => Boolean(source));
}

async function extractInlineTranslationSource(userQuery: string): Promise<TranslationSource | null> {
    const query = userQuery.trim();
    if (!query) return null;

    try {
        const response = await chatCompletion(
            resolveModelByRole("intent"),
            [
                { role: "system", content: buildInlineTranslationSourceExtractionPrompt() },
                { role: "user", content: query },
            ],
            undefined,
            4096,
            0,
            {
                responseFormat: {
                    type: "json_schema",
                    json_schema: {
                        name: "inline_translation_source",
                        strict: true,
                        schema: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                                sourceText: { type: "string" },
                                targetLanguage: { anyOf: [{ type: "string", enum: ["zh", "en", "ja", "ko"] }, { type: "null" }] },
                            },
                            required: ["sourceText", "targetLanguage"],
                        },
                    },
                },
            }
        );
        const parsed = parseJsonObject(response.choices[0]?.message?.content);
        const sourceText = typeof parsed?.sourceText === "string" ? parsed.sourceText.trim() : "";
        if (!sourceText) return null;
        return {
            id: "pasted_text",
            title: "Pasted text",
            text: sourceText,
            targetLanguage: normalizeTargetLanguage(parsed?.targetLanguage),
        };
    } catch (err: any) {
        console.warn(`[runTranslationFastPath] Inline source extraction failed: ${err?.message || err}`);
        return null;
    }
}

export async function fetchDocumentSource(
    apiGatewayUrl: string,
    docId: string,
    parseMode: "default" | "exact",
    fallbackToDefault = true
): Promise<TranslationSource | null> {
    const url = `${apiGatewayUrl}/api/v1/internal/documents/${docId}/text?parseMode=${encodeURIComponent(parseMode)}`;
    const layoutDeadline = Date.now() + EXACT_LAYOUT_HANDOFF_TIMEOUT_MS;
    let missingExactLayoutReads = 0;

    while (true) {
        try {
            const res = await fetch(url);
            if (res.ok) {
                const data = await res.json() as any;
                const text = typeof data?.text === "string" ? data.text.trim() : "";
                if (text) {
                    const layout = data?.layout?.version === 1 && Array.isArray(data.layout.pages)
                        ? data.layout as TranslationLayoutDocument
                        : undefined;
                    const layoutExpected = parseMode === "exact"
                        && Number(data?.extractionAudit?.layoutOcrRequestCount || 0) > 0;
                    if (parseMode === "exact" && !layout) {
                        missingExactLayoutReads += 1;
                        const shouldRetry = Date.now() < layoutDeadline
                            && (layoutExpected || missingExactLayoutReads === 1);
                        if (shouldRetry) {
                            await new Promise(resolve => setTimeout(resolve, EXACT_LAYOUT_HANDOFF_POLL_MS));
                            continue;
                        }
                        if (layoutExpected) {
                            throw new ExactLayoutHandoffError(
                                `Exact layout hand-off timed out for docId=${docId} after ${missingExactLayoutReads} reads`,
                            );
                        }
                    }
                    return {
                        id: safeTranslationId(docId, "document"),
                        title: typeof data?.filename === "string" && data.filename.trim() ? data.filename.trim() : docId,
                        text,
                        docId,
                        parseMode: data?.sourceParseMode === "default" || data?.sourceParseMode === "exact" ? data.sourceParseMode : parseMode,
                        ...(layout ? { layout } : {}),
                    };
                }
            } else {
                console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: status=${res.status}`);
            }
        } catch (err: any) {
            const message = String(err?.message || err);
            if (err instanceof ExactLayoutHandoffError) throw err;
            console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: ${message}`);
        }
        break;
    }

    if (parseMode === "exact" && fallbackToDefault) {
        return fetchDocumentSource(apiGatewayUrl, docId, "default", false);
    }
    return null;
}

export async function fetchSourcesFromDocuments(promptContext?: PromptContext): Promise<TranslationSource[]> {
    const docIds = (promptContext?.attachmentDocIds ?? [])
        .filter((docId): docId is string => typeof docId === "string" && docId.length > 0);
    if (docIds.length === 0) return [];

    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const sources: TranslationSource[] = [];
    const parseModeByDocId = promptContext?.translationSourceParseModeByDocId ?? {};
    const targetLanguage = normalizeTargetLanguage(promptContext?.translationTargetLanguage);

    for (let index = 0; index < docIds.length; index++) {
        const docId = docIds[index]!;
        const parseMode = promptContext?.classifiedIntent === "translation"
            ? (parseModeByDocId[docId] || "exact")
            : "default";
        // A translation must use the exact source selected by the gateway. Downgrading to the
        // lightweight/default cache can silently omit graphic text or document structure.
        const allowDefaultFallback = promptContext?.classifiedIntent !== "translation";
        const source = await fetchDocumentSource(apiGatewayUrl, docId, parseMode, allowDefaultFallback);
        if (source) sources.push({ ...source, id: safeTranslationId(source.id, `document_${index + 1}`), targetLanguage });
    }

    return sources;
}

async function resolveTranslationSources(userQuery: string, promptContext?: PromptContext): Promise<TranslationSource[]> {
    const hasAttachmentDocs = (promptContext?.attachmentDocIds ?? []).some((docId) => typeof docId === "string" && docId.length > 0);
    if (promptContext?.classifiedIntent === "translation" && hasAttachmentDocs) {
        const documents = await fetchSourcesFromDocuments(promptContext);
        if (documents.length > 0) return documents;
    }

    const inline = sourcesFromInlineBlocks(promptContext);
    if (inline.length > 0) return inline;

    const documents = await fetchSourcesFromDocuments(promptContext);
    if (documents.length > 0) return documents;

    const pasted = await extractInlineTranslationSource(userQuery);
    return pasted ? [pasted] : [];
}

function combineSources(sources: TranslationSource[]): string {
    return sources.map((source) => `[${source.title}]\n${source.text}`).join("\n\n").trim();
}

type OaStrategyPayload = {
    intro?: string;
    question: string;
    options: Array<{
        id: string;
        label: string;
        description: string;
        risk: string;
        prompt: string;
    }>;
};

type OaDocumentContext = {
    text: string;
    sourceCount: number;
    titles: string[];
    totalChars: number;
    truncated: boolean;
};

function cleanShortText(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function normalizeOaStrategyPayload(raw: any): OaStrategyPayload | null {
    const question = cleanShortText(raw?.question) || "请选择本次 OA 答复策略。";
    const options = (Array.isArray(raw?.options) ? raw.options : [])
        .map((option: any, index: number) => {
            const label = cleanShortText(option?.label);
            const description = cleanShortText(option?.description);
            const risk = cleanShortText(option?.risk) || "Needs final calibration against the OA and claim text.";
            const prompt = cleanShortText(option?.prompt) ||
                cleanShortText(option?.nextPrompt) ||
                cleanShortText(option?.draftPrompt) ||
                (label && description ? `Draft an OA response using the "${label}" strategy: ${description}` : "");
            return {
                id: cleanShortText(option?.id) || `option_${index + 1}`,
                label,
                description,
                risk,
                prompt,
            };
        })
        .filter((option: OaStrategyPayload["options"][number]) => option.label && option.description && option.prompt)
        .slice(0, 3);

    if (options.length < 2) return null;
    return {
        intro: cleanShortText(raw?.intro),
        question,
        options
    };
}

function mergeSources(primary: TranslationSource[], secondary: TranslationSource[]): TranslationSource[] {
    const seen = new Set<string>();
    const merged: TranslationSource[] = [];
    for (const source of [...primary, ...secondary]) {
        const key = source.docId || source.id || source.title;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(source);
    }
    return merged;
}

function buildOaDocumentContext(sources: TranslationSource[]): OaDocumentContext {
    const usable = sources.filter((source) => source.text.trim().length > 0);
    if (usable.length === 0) {
        return { text: "", sourceCount: 0, titles: [], totalChars: 0, truncated: false };
    }

    const titles = usable.map((source) => source.title);
    const totalChars = usable.reduce((sum, source) => sum + source.text.trim().length, 0);
    const sections: string[] = [
        `[ATTACHED DOCUMENTS SUMMARY]`,
        `Resolved files: ${usable.length}`,
        ...usable.map((source, index) => {
            const mode = source.parseMode ? `, parseMode=${source.parseMode}` : "";
            return `${index + 1}. ${source.title} (${source.text.trim().length} chars${mode})`;
        }),
        "",
        "Read every file section below before deciding strategy. If one file is merely background or prior art, say so briefly instead of ignoring it.",
    ];

    usable.forEach((source, index) => {
        sections.push("", `[DOCUMENT ${index + 1}: ${source.title}]`, source.text.trim());
    });

    return {
        text: sections.join("\n").trim(),
        sourceCount: usable.length,
        titles,
        totalChars,
        truncated: false,
    };
}

function buildPrebuiltOaDocumentContext(promptContext?: PromptContext): OaDocumentContext | null {
    const text = typeof promptContext?.oaDocumentContextText === "string"
        ? promptContext.oaDocumentContextText.trim()
        : "";
    if (!text) return null;

    const titles = Array.isArray(promptContext?.oaDocumentContextTitles)
        ? promptContext.oaDocumentContextTitles
            .map((title) => String(title || "").trim())
            .filter(Boolean)
        : [];
    const sourceCount = Math.max(
        1,
        typeof promptContext?.oaDocumentContextSourceCount === "number"
            ? promptContext.oaDocumentContextSourceCount
            : titles.length
    );
    const summary = [
        "[ATTACHED DOCUMENTS SUMMARY]",
        `Resolved files: ${sourceCount}`,
        ...titles.map((title, index) => `${index + 1}. ${title}`),
        "",
        "Read every attached document section below before deciding strategy.",
        "",
        text,
    ].join("\n").trim();

    return {
        text: summary,
        sourceCount,
        titles,
        totalChars: text.length,
        truncated: false,
    };
}

async function resolveOaDocumentContext(promptContext?: PromptContext): Promise<OaDocumentContext> {
    const inline = sourcesFromInlineBlocks(promptContext);
    const inlineDocIds = new Set(inline.map((source) => source.docId).filter((docId): docId is string => Boolean(docId)));
    const missingDocIds = (promptContext?.attachmentDocIds ?? []).filter((docId) => !inlineDocIds.has(docId));

    const documents = missingDocIds.length > 0
        ? await fetchSourcesFromDocuments({ ...promptContext, attachmentDocIds: missingDocIds })
        : [];

    const context = buildOaDocumentContext(mergeSources(inline, documents));
    if (context.text) return context;

    return buildPrebuiltOaDocumentContext(promptContext) ?? context;
}

export async function generateOaStrategyPayload(
    userQuery: string,
    promptContext?: PromptContext,
    resolvedContext?: OaDocumentContext
): Promise<OaStrategyPayload | null> {
    const documentContext = resolvedContext ?? await resolveOaDocumentContext(promptContext);
    if (!documentContext.text) return null;

    // ==========================================
    // Step 2: 执行结构化分析 ( CoT 推理步骤 )
    // ==========================================
    let analysis: any = null;
    try {
        const analysisResponse = await chatCompletion(
            resolveModelByRole("review"),
            [
                {
                    role: "system" as const,
                    content: buildOaAnalysisPrompt(documentContext.truncated)
                },
                {
                    role: "user" as const,
                    content: `OA context:\n${documentContext.text}`
                }
            ],
            undefined,
            4096,
            0,
            { responseFormat: { type: "json_object" } }
        );

        const rawAnalysis = analysisResponse.choices?.[0]?.message?.content || "";
        analysis = parseJsonObject(rawAnalysis);
        if (!analysis) {
            throw new Error(`Failed to parse analysis JSON from response: ${rawAnalysis}`);
        }
    } catch (e: any) {
        console.warn(`[OAContext] Step 2 JSON analysis failed: ${e?.message || e}`);
        return null;
    }

    // 输出结构化分析结果日志以供审计排查
    console.log(
        `[OAContext] Analysis Summary: round=${analysis.oa_round}, truncated=${analysis.context_truncated}, spec_support_count=${analysis.spec_support?.length ?? 0}, claim_spec_gap=${Boolean(analysis.claim_spec_gap?.exists)}`
    );

    // ==========================================
    // Step 2 的完整语义信号交给统一 Planner 判断策略可行性
    // ==========================================
    const plannerPrompt = buildOaStrategyPlannerPrompt(JSON.stringify(analysis, null, 2));

    // ==========================================
    // Step 3: 基于 Step 2 结果生成 2-3 个策略卡片
    // ==========================================
    const messages = [
        {
            role: "system" as const,
            content: plannerPrompt
        },
        {
            role: "user" as const,
            content: [
                "Latest user request:",
                userQuery,
                "",
                "OA document context:",
                documentContext.text,
                "",
                "Return JSON shape:",
                '{"intro":"short user-facing note","question":"short choice question","options":[{"id":"...","label":"...","description":"...","risk":"...","prompt":"..."}]}'
            ].join("\n")
        }
    ];

    try {
        const response = await chatCompletion(
            resolveModelByRole("review"),
            messages,
            undefined,
            4096,
            0,
            {
                responseFormat: {
                    type: "json_schema",
                    json_schema: {
                        name: "oa_strategy_payload",
                        strict: true,
                        schema: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                                intro: { type: "string" },
                                question: { type: "string" },
                                options: {
                                    type: "array",
                                    minItems: 2,
                                    maxItems: 3,
                                    items: {
                                        type: "object",
                                        additionalProperties: false,
                                        properties: {
                                            id: { type: "string" },
                                            label: { type: "string" },
                                            description: { type: "string" },
                                            risk: { type: "string" },
                                            prompt: { type: "string" },
                                        },
                                        required: ["id", "label", "description", "risk", "prompt"],
                                    },
                                },
                            },
                            required: ["intro", "question", "options"],
                        },
                    },
                },
            }
        );

        const rawContent = response.choices?.[0]?.message?.content || "";
        const parsed = parseJsonObject(rawContent);
        const payload = normalizeOaStrategyPayload(parsed);
        if (!payload) {
            throw new Error(`Strategy payload is empty or invalid after normalization. Raw response: ${rawContent}`);
        }
        return payload;
    } catch (err: any) {
        // 降级异常 2：Step 3 最终卡片卡死或 JSON 格式损坏
        console.error(`[OAContext] Step 3 strategy planner failed: ${err?.message || err}`);
        // 返回 null。这将在 runOaStrategyFastPath 里自动触发 generateOaStrategyFallbackText 纯文字输出建议。
        return null;
    }
}

async function generateOaStrategyFallbackText(userQuery: string, documentContext: OaDocumentContext): Promise<string> {
    const response = await chatCompletion(
        resolveModelByRole("review"),
        [
            {
                role: "system" as const,
                content: buildOaStrategyFallbackPrompt()
            },
            {
                role: "user" as const,
                content: [
                    "Latest user request:",
                    userQuery,
                    "",
                    `Resolved attached files: ${documentContext.sourceCount}`,
                    documentContext.titles.length > 0 ? `File titles: ${documentContext.titles.join("、")}` : "",
                    "",
                    "OA document context:",
                    documentContext.text,
                    "",
                    "Return a short response with: core rejection grounds, response strategy, and next drafting step."
                ].filter(Boolean).join("\n")
            }
        ],
        undefined,
        4096,
        0.2
    );
    const content = cleanShortText(response.choices?.[0]?.message?.content);
    if (!content) throw new Error("OA strategy fallback model returned empty content.");
    return content;
}

async function runOaStrategyFastPath(threadId: string, userQuery: string, promptContext?: PromptContext): Promise<void> {
    const bus = getBus(threadId);
    const coverageStatus = resolveOaCoverageStatus(promptContext);
    if (coverageStatus === "failed") {
        bus?.emit_workflow_stage("oa_file_read", "failed", {
            code: "OA_FILE_COVERAGE_FAILED",
            message: "No OA attachment produced readable text.",
        });
        bus?.emit_reply_chunk("这次上传的 OA 附件均未能提取出可读正文，系统已停止生成答复策略，避免在缺少原文依据时给出不可靠结论。请稍后重试解析，或重新上传清晰、可读取的文件。");
        bus?.emit_status("assistant", "error", "No OA attachment produced readable text.", {
            code: "OA_FILE_COVERAGE_FAILED",
            retryable: true,
        });
        return;
    }
    bus?.emit_status("assistant", "working", "正在整理 OA 答复策略...");

    console.log(
        `[OAContext] strategy attachmentDocIds=${promptContext?.attachmentDocIds?.length ?? 0} inlineBlocks=${promptContext?.inlineDocumentBlocks?.length ?? 0} inlineChars=${(promptContext?.inlineDocumentBlocks ?? []).reduce((sum, block) => sum + String(block || "").length, 0)} prebuiltChars=${String(promptContext?.oaDocumentContextText || "").length}`
    );
    const context = await resolveOaDocumentContext(promptContext);
    const payload = context.text ? await generateOaStrategyPayload(userQuery, promptContext, context) : null;
    if (context.text && !payload) {
        const fallback = await generateOaStrategyFallbackText(userQuery, context);
        bus?.emit_workflow_stage("oa_strategy", "degraded", {
            code: "OA_STRATEGY_STRUCTURED_OUTPUT_FAILED",
            message: "Structured strategy generation failed; a model-generated plain-text strategy was returned.",
        });
        bus?.emit_task_outcome("degraded", { strategyFormat: "plain_text" });
        bus?.emit_reply_chunk(fallback);
        return;
    }
    if (!payload) {
        bus?.emit_workflow_stage("oa_file_read", "failed", {
            code: "OA_CONTEXT_MISSING",
            message: "No readable OA attachment text was available.",
        });
        bus?.emit_status("assistant", "error", "请先上传可读取的审查意见通知书或相关 OA 文件。");
        return;
    }

    const resolvedTitles = context.titles.slice(0, 5).join("、");
    const coverageNotice = coverageStatus === "degraded"
        ? "部分附件或页面未能成功解析；以下策略仅基于已读取内容，正式答复前必须复核缺失页面。\n\n"
        : "";
    const contextNotice = context.sourceCount > 0
        ? `我已读取 ${context.sourceCount} 个附件${resolvedTitles ? `（${resolvedTitles}${context.titles.length > 5 ? "等" : ""}）` : ""}，下面按这些材料合并给出策略。\n\n`
        : "";
    const visibleIntro = `${coverageNotice}${contextNotice}${payload.intro || payload.question}`;
    if (visibleIntro) {
        bus?.emit_reply_chunk(`${visibleIntro.trim()}\n\n`);
    }

    const startedAt = Date.now();
    bus?.emit_tool("propose_oa_strategies", "running", payload.question);
    const result = await propose_oa_strategies.execute({
        question: payload.question,
        options: payload.options,
        __threadId: threadId
    });

    if ((result as any)?.error) {
        bus?.emit_tool("propose_oa_strategies", "error", String((result as any).error), Date.now() - startedAt);
        bus?.emit_status("assistant", "error", String((result as any).error));
        bus?.emit_reply_chunk("OA 策略卡片生成失败，请稍后重试。");
        return;
    }

    bus?.emit_tool("propose_oa_strategies", "success", String(payload.options.length), Date.now() - startedAt);
    bus?.emit_workflow_stage(
        "oa_strategy",
        coverageStatus === "degraded" ? "review_required" : "success",
        { optionCount: payload.options.length, coverageStatus: coverageStatus || "unknown" },
    );
    bus?.emit_task_outcome(
        coverageStatus === "degraded" ? "review_required" : "success",
        { optionCount: payload.options.length, coverageStatus: coverageStatus || "unknown" },
    );
    bus?.emit_status("assistant", "done", "OA strategy cards ready");
}

async function generateOaDraftInstruction(userQuery: string, structuredHistory?: any[], promptContext?: PromptContext): Promise<{ strategyInstruction: string; caseNotes?: string }> {
    const documentContext = await resolveOaDocumentContext(promptContext);
    const messages: any[] = [
        {
            role: "system" as const,
            content: buildOaDraftInstructionPrompt()
        }
    ];

    const history = structuredHistory ?? promptContext?.structuredHistory ?? [];
    for (const h of history) {
        messages.push({
            role: h.role === "assistant" ? "assistant" : "user",
            content: h.content ?? "",
        });
    }

    messages.push({
        role: "user" as const,
        content: [
            "Latest user request:",
            userQuery,
            "",
            "OA context:",
            documentContext.text || "(No extracted document context available.)"
        ].join("\n")
    });

    try {
        const response = await chatCompletion(
            resolveModelByRole("review"),
            messages,
            undefined,
            2048,
            0,
            { responseFormat: { type: "json_object" } }
        );
        const parsed = parseJsonObject(response.choices?.[0]?.message?.content);
        const strategyInstruction = cleanShortText(parsed?.strategyInstruction);
        if (strategyInstruction) {
            return {
                strategyInstruction,
                caseNotes: cleanShortText(parsed?.caseNotes)
            };
        }
    } catch (err: any) {
        console.warn(`[runOaDraftFastPath] Draft instruction generation failed: ${err?.message || err}`);
    }

    return {
        strategyInstruction: `${userQuery}\n\n请基于当前 OA 材料起草正式答复文件。如果需要修改权利要求，请优先考虑补充执行主体或澄清技术名词以明确应用场景，避免不必要的实质性缩窄。`,
    };
}

async function runOaDraftFastPath(threadId: string, userQuery: string, promptContext?: PromptContext): Promise<void> {
    const bus = getBus(threadId);
    throwIfExecutionCancelled(threadId, promptContext?.workflowExecutionId);
    if (resolveOaCoverageStatus(promptContext) === "failed") {
        bus?.emit_workflow_stage("oa_file_read", "failed", {
            code: "OA_FILE_COVERAGE_FAILED",
            message: "No OA attachment produced readable text.",
        });
        bus?.emit_reply_chunk("这次上传的 OA 附件均未能提取出可读正文，系统已停止起草正式答复，避免生成没有原文依据的文件。请稍后重试解析，或重新上传清晰、可读取的文件。");
        bus?.emit_status("drafter", "error", "No OA attachment produced readable text.", {
            code: "OA_FILE_COVERAGE_FAILED",
            retryable: true,
        });
        return;
    }
    bus?.emit_status("drafter", "working", "正在准备 OA 正式答复文件...");

    const documentContext = await resolveOaDocumentContext(promptContext);
    const instruction = await generateOaDraftInstruction(userQuery, promptContext?.structuredHistory, promptContext);
    const result = await draft_oa_reply.execute({
        strategyInstruction: instruction.strategyInstruction,
        caseNotes: instruction.caseNotes,
        __threadId: threadId,
        __parseMode: promptContext?.documentParseMode || "default",
        __intent: "patent_oa_draft",
        __attachmentDocIds: promptContext?.attachmentDocIds ?? [],
        __geminiFileRefs: promptContext?.geminiFileRefs,
        __documentContext: documentContext.text,
        __structuredHistory: promptContext?.structuredHistory,
        __currentUserQuery: userQuery,
        __orgId: promptContext?.orgId,
        __oaDocumentIndex: promptContext?.oaDocumentIndex,
        __oaCoverageManifest: promptContext?.oaCoverageManifest,
        __workflowExecutionId: promptContext?.workflowExecutionId,
    });

    if ((result as any)?.error) {
        bus?.emit_status("drafter", "error", String((result as any).error));
        bus?.emit_reply_chunk("这次 OA 正式答复文件没有生成成功，请稍后重试或补充审查意见文件。");
        return;
    }

    if ((result as any)?.status === "review_required") {
        bus?.emit_reply_chunk("OA 答复草稿已生成，正文自动修订已经结束。当前仍有正文、形式或原始证据需要律师确认，因此暂不标记为最终完成；请根据画布中的自查反馈逐项核对。");
        bus?.emit_status("assistant", "done", "OA draft requires lawyer review");
        return;
    }

    await emitOaDraftSummary(
        threadId,
        userQuery,
        instruction.strategyInstruction,
        instruction.caseNotes
    );
    bus?.emit_status("assistant", "done", "OA draft complete");
}

async function emitTranslationCompletionMetadata(
    threadId: string,
    userQuery: string,
    report: TranslationCompletionReport,
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) return;

    try {
        const response = await chatCompletion(
            resolveModelByRole("translation"),
            [
                {
                    role: "system",
                    content: buildTranslationCompletionReplyPrompt(),
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        request: userQuery,
                        translationReport: report,
                    }),
                },
            ],
            undefined,
            2048,
            0.2,
            { responseFormat: { type: "json_object" } },
        );
        const parsed = parseJsonObject(response.choices?.[0]?.message?.content);
        const documentMetadata = Array.isArray(parsed?.documents) ? parsed.documents : [];
        for (const document of report.documents) {
            const match = documentMetadata.find((candidate: any) => cleanShortText(candidate?.id) === document.id);
            document.displayTitle = cleanShortText(match?.title) || deriveTranslationDocumentTitle(document);
        }
        report.title = report.documents.length === 1
            ? report.documents[0]?.displayTitle
            : cleanShortText(parsed?.title)
                || report.documents.map(document => document.displayTitle).filter(Boolean).join("、");
        report.summary = cleanShortText(parsed?.summary);
        const reply = cleanShortText(parsed?.reply) || report.summary;
        if (!reply) throw new Error("Translation completion model returned no useful reply");
        bus.emit_reply_chunk(reply);
    } catch (error: any) {
        console.error(`[TranslationCompletionMetadata] Falling back to structured content: ${error?.message || error}`);
        for (const document of report.documents) {
            document.displayTitle = deriveTranslationDocumentTitle(document);
        }
        report.title = report.documents.length === 1
            ? report.documents[0]?.displayTitle
            : report.documents.map(document => document.displayTitle).filter(Boolean).join("、");
        const firstDocument = report.documents[0];
        const themes = firstDocument?.headings.slice(0, 3).join("、");
        const subject = report.title || firstDocument?.title || firstDocument?.id;
        const fallback = `《${subject}》的译文已完成并放入画布。${themes ? `内容涵盖${themes}；` : ""}建议先核对标题层级、术语和列表衔接，再按需编辑或导出。`;
        report.summary = themes
            ? `内容涵盖${themes}，建议重点核对术语和段落结构。`
            : `翻译已完成，建议重点核对术语和段落结构。`;
        bus.emit_reply_chunk(fallback);
    }
}

async function emitOaDraftSummary(
    threadId: string,
    userQuery: string,
    strategyInstruction: string,
    caseNotes?: string
) {
    const bus = getBus(threadId);
    if (!bus) return;

    try {
        await chatCompletionStream(
            resolveModelByRole("review"),
            [
                {
                    role: "system",
                    content: buildOaDraftCompletionReplyPrompt(),
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        request: userQuery,
                        strategyInstruction,
                        caseNotes: caseNotes || "",
                    }),
                },
            ],
            [],
            512,
            (text) => bus.emit_reply_chunk(text),
            0.2
        );
    } catch {
        bus.emit_reply_chunk("OA 答复及权利要求修改文件已经成功在画布中生成，请重点核对意见陈述书和权利要求修改部分。");
    }
}

async function runCanvasParagraphRevisionFastPath(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext,
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) return;

    bus.emit_status("assistant", "working", "正在根据您的要求调整选中段落...");
    try {
        const response = await chatCompletion(
            resolveModelByRole("drafting"),
            [
                { role: "system", content: buildCanvasParagraphRevisionPrompt() },
                { role: "user", content: userQuery },
            ],
            undefined,
            8192,
            0.2,
            { responseFormat: { type: "json_object" } },
        );
        const parsed = parseJsonObject(response.choices?.[0]?.message?.content);
        const revisedText = cleanShortText(parsed?.revisedText);
        if (!revisedText) throw new Error("The revision model returned an empty paragraph");

        const rationale = cleanShortText(parsed?.rationale) || "已按您的要求生成段落级修改。";
        const assistantReply = cleanShortText(parsed?.assistantReply) || "修改建议已放到画布中，请对照确认后选择接受或保留原文。";
        bus.emit_canvas_paragraph_revision({
            revisedText,
            rationale,
            ...(promptContext?.canvasParagraphContext
                ? { context: promptContext.canvasParagraphContext }
                : {}),
        });
        bus.emit_reply_chunk(assistantReply);
        bus.emit_status("assistant", "done", "Paragraph revision ready");
    } catch (err: any) {
        console.error(`[runCanvasParagraphRevisionFastPath] ${err?.message || err}`);
        bus.emit_status("assistant", "error", "选中段落修改失败，请稍后重试。");
        bus.emit_reply_chunk("这次段落修改没有成功，我没有改动画布原文。请稍后重试。 ");
    }
}

async function emitMissingTranslationSourceReply(threadId: string, userQuery: string, promptContext?: PromptContext) {
    const bus = getBus(threadId);
    if (!bus) return;

    try {
        await chatCompletionStream(
            resolveModelByRole("translation"),
            [
                { role: "system", content: buildMissingTranslationSourceReplyPrompt() },
                {
                    role: "user",
                    content: JSON.stringify({
                        request: userQuery,
                        attachedDocumentCount: promptContext?.attachmentDocIds?.length ?? 0,
                        inlineDocumentCount: promptContext?.inlineDocumentBlocks?.length ?? 0,
                    }),
                },
            ],
            [],
            256,
            (text) => bus.emit_reply_chunk(text),
            0.2
        );
    } catch {
        bus.emit_reply_chunk("我还没有收到可翻译的原文。请上传专利文件或直接粘贴需要翻译的内容，我就可以继续处理。");
    }
}

async function runTranslationFastPath(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);
    throwIfExecutionCancelled(threadId, promptContext?.workflowExecutionId);

    const sources = await resolveTranslationSources(userQuery, promptContext);
    if (sources.length === 0) {
        await emitMissingTranslationSourceReply(threadId, userQuery, promptContext);
        bus.emit_status("assistant", "done", "Waiting for translation source");
        return;
    }

    bus.emit_canvas_intent("translation");
    bus.emit_status("translator", "start", sources.length > 1 ? `Translating ${sources.length} files...` : "Translating document...");

    const translatedDocs: Array<TranslationSource & {
        draft: string;
        draftSegmentsJson: string;
        segmentsJson: string;
        reconciliationJson: string;
        layoutJson?: string;
    }> = [];
    let translationQaStatus: "success" | "degraded" | "review_required" = "success";

    let overallTargetLanguage = normalizeTargetLanguage(promptContext?.translationTargetLanguage) || sources[0]?.targetLanguage;
    if (!overallTargetLanguage) overallTargetLanguage = sources.some(source => /[\u3400-\u9fff]/.test(source.text)) ? "en" : "zh";

    for (let index = 0; index < sources.length; index++) {
        throwIfExecutionCancelled(threadId, promptContext?.workflowExecutionId);
        const source = sources[index]!;
        const checkpointId = safeTranslationId(source.docId || source.id, `document_${index + 1}`);
        const checkpointPrefix = sources.length > 1 ? `translations/${checkpointId}` : "";
        globalVFS.write("source.txt", source.text);
        bus.emit_vfs("source.txt", source.text);
        bus.emit_tool("translate_document", "running", source.title);

        const startedAt = Date.now();
        const result = await translate_document.execute({
            __threadId: threadId,
            __parseMode: "exact",
            __intent: "translation",
            __attachmentDocIds: source.docId ? [source.docId] : [],
            __translationTerminology: promptContext?.translationTerminology ?? [],
            __translationTargetLanguage: overallTargetLanguage,
            __translationStylePreferences: promptContext?.userPreferences || "",
            __translationSourceExtractionAudits: source.docId
                ? [promptContext?.translationSourceExtractionAuditsByDocId?.[source.docId]].filter(Boolean)
                : [],
            __translationCheckpointPrefix: checkpointPrefix,
            __currentUserQuery: userQuery,
            __isFastPath: true,
            __sourceText: source.text,
            __translationSourceLayout: source.layout,
        });
        const latencyMs = Date.now() - startedAt;

        if (result?.error) {
            bus.emit_tool("translate_document", "error", source.title, latencyMs);
            throw new Error(`${source.title}: ${String(result.error)}`);
        }

        translatedDocs.push({
            ...source,
            draft: String(result?.draft || globalVFS.read("draft.txt") || ""),
            draftSegmentsJson: globalVFS.read("draft_segments.json") || "{}",
            segmentsJson: globalVFS.read("segments.json") || "[]",
            reconciliationJson: globalVFS.read("translation_reconciliation.json") || JSON.stringify(result?.reconciliation || {}),
            layoutJson: globalVFS.read("translation_layout.json") || undefined,
        });
        bus.emit_tool("translate_document", "success", source.title, latencyMs);
    }

    if (translatedDocs.length > 1) {
        const manifest = {
            version: 1,
            intent: "translation",
            documents: translatedDocs.map((doc, index) => {
                const id = safeTranslationId(doc.docId || doc.id, `document_${index + 1}`);
                const basePath = `translations/${id}`;
                const sourcePath = `${basePath}/source.txt`;
                const draftPath = `${basePath}/draft.txt`;
                const segmentsPath = `${basePath}/segments.json`;
                const draftSegmentsPath = `${basePath}/draft_segments.json`;
                const reconciliationPath = `${basePath}/translation_reconciliation.json`;
                const translationEditsPath = `${basePath}/translation_edits.json`;
                const layoutPath = `${basePath}/translation_layout.json`;
                globalVFS.write(sourcePath, doc.text);
                globalVFS.write(draftPath, doc.draft);
                globalVFS.write(segmentsPath, doc.segmentsJson);
                globalVFS.write(draftSegmentsPath, doc.draftSegmentsJson);
                globalVFS.write(reconciliationPath, doc.reconciliationJson);
                globalVFS.write(translationEditsPath, "{}");
                if (doc.layoutJson) globalVFS.write(layoutPath, doc.layoutJson);
                bus.emit_vfs(sourcePath, doc.text);
                bus.emit_vfs(draftPath, doc.draft);
                bus.emit_vfs(segmentsPath, doc.segmentsJson);
                bus.emit_vfs(draftSegmentsPath, doc.draftSegmentsJson);
                bus.emit_vfs(reconciliationPath, doc.reconciliationJson);
                bus.emit_vfs(translationEditsPath, "{}");
                if (doc.layoutJson) bus.emit_vfs(layoutPath, doc.layoutJson);
                return {
                    id,
                    title: doc.title,
                    docId: doc.docId,
                    sourcePath,
                    draftPath,
                    segmentsPath,
                    draftSegmentsPath,
                    reconciliationPath,
                    translationEditsPath,
                    ...(doc.layoutJson ? { layoutPath } : {}),
                };
            }),
        };
        const combinedSource = combineSources(translatedDocs);
        const combinedDraft = translatedDocs.map((doc) => `## ${doc.title}\n\n${doc.draft}`).join("\n\n").trim();
        const manifestJson = JSON.stringify(manifest, null, 2);
        globalVFS.write("translation_manifest.json", manifestJson);
        globalVFS.write("source.txt", combinedSource);
        globalVFS.write("draft.txt", combinedDraft);
        globalVFS.write("translation_edits.json", "{}");
        bus.emit_vfs("translation_manifest.json", manifestJson);
        bus.emit_vfs("source.txt", combinedSource);
        bus.emit_vfs("draft.txt", combinedDraft);
        bus.emit_vfs("translation_edits.json", "{}");
        bus.emit_draft_snapshot(combinedDraft);
        // QA is intentionally disabled for this path. Persist an explicit skipped
        // stage so operators never mistake "no QA events" for a stalled QA run.
        translationQaStatus = "success";
        bus.emit_workflow_stage("qa", "success", {
            skipped: true,
            reason: "disabled_for_translation_fast_path",
            done: 0,
            total: 0,
        });
        bus.emit_task_outcome(translationQaStatus, {
            workflow: "translation",
            qaStatus: translationQaStatus,
            documentCount: translatedDocs.length,
        });
        const report = buildTranslationCompletionReport(translatedDocs, overallTargetLanguage, translationQaStatus);
        await emitTranslationCompletionMetadata(threadId, userQuery, report);
        const reportJson = JSON.stringify(report, null, 2);
        globalVFS.write("translation_report.json", reportJson);
        bus.emit_vfs("translation_report.json", reportJson);
        bus.emit_status("translator", "done", "Translation complete");
        return;
    }

    globalVFS.write("translation_edits.json", "{}");
    bus.emit_vfs("translation_edits.json", "{}");
    // QA is intentionally disabled for this path. Persist an explicit skipped
    // stage so operators never mistake "no QA events" for a stalled QA run.
    translationQaStatus = "success";
    bus.emit_workflow_stage("qa", "success", {
        skipped: true,
        reason: "disabled_for_translation_fast_path",
        done: 0,
        total: 0,
    });
    bus.emit_task_outcome(translationQaStatus, {
        workflow: "translation",
        qaStatus: translationQaStatus,
        documentCount: 1,
    });
    const report = buildTranslationCompletionReport(translatedDocs, overallTargetLanguage, translationQaStatus);
    await emitTranslationCompletionMetadata(threadId, userQuery, report);
    const reportJson = JSON.stringify(report, null, 2);
    globalVFS.write("translation_report.json", reportJson);
    bus.emit_vfs("translation_report.json", reportJson);
    bus.emit_status("translator", "done", "Translation complete");
}

export async function runLegalStream(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    globalVFS.clear(threadId);
    globalVFS.attachThread(threadId);

    bus.emit_runtime_audit({
        promptVersion: LEGAL_PROMPT_VERSION,
        modelVersions: {
            unified: resolveModelByRole("unified"),
            supervisor: resolveModelByRole("supervisor"),
            drafting: resolveModelByRole("drafting"),
            translation: resolveModelByRole("translation"),
            intent: resolveModelByRole("intent"),
            extraction: resolveModelByRole("extraction"),
            research: resolveModelByRole("research"),
            review: resolveModelByRole("review"),
            vision: resolveModelByRole("vision"),
        },
    });

    if (promptContext?.previousVfsFiles) {
        for (const [filePath, content] of Object.entries(promptContext.previousVfsFiles)) {
            globalVFS.writeSilent(filePath, content);

        }
    }

    try {
        await globalVFS.runWithThread(threadId, async () => {
            const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];
            if (!didLogModelRouting) {
                didLogModelRouting = true;
                console.log(
                    `[runLegalStream] model routing unified=${resolveModelByRole("unified")} supervisor=${resolveModelByRole("supervisor")} drafting=${resolveModelByRole("drafting")} translation=${resolveModelByRole("translation")} intent=${resolveModelByRole("intent")} research=${resolveModelByRole("research")} review=${resolveModelByRole("review")}`
                );
            }

            if (promptContext?.classifiedIntent === "translation") {
                await runTranslationFastPath(threadId, userQuery, promptContext);
                return;
            }

            if (promptContext?.classifiedIntent === "patent_oa_strategy") {
                await runOaStrategyFastPath(threadId, userQuery, promptContext);
                return;
            }

            if (promptContext?.classifiedIntent === "patent_oa_draft") {
                await runOaDraftFastPath(threadId, userQuery, promptContext);
                return;
            }

            if (promptContext?.classifiedIntent === "canvas_paragraph_revision") {
                await runCanvasParagraphRevisionFastPath(threadId, userQuery, promptContext);
                return;
            }

            const unifiedTools = selectUnifiedAgentTools(promptContext?.classifiedIntent);
            const agent = new DeepAgent("assistant", middlewares, unifiedTools);
            const prompt = buildUnifiedAgentPrompt(promptContext);

            // Build multimodal content if image references exist. Gemini File API
            // documents travel through promptContext so the native Gemini client can
            // attach fileData parts without serializing them as text.
            let finalQuery: any = userQuery;
            const contentParts: any[] = [{ type: "text", text: userQuery }];

            // Vision images (base64 data URIs)
            if (promptContext?.fileUris && promptContext.fileUris.length > 0) {
                contentParts.push(...promptContext.fileUris.map(uri => ({
                    type: "image_url",
                    image_url: { url: uri }
                })));
            }

            if (contentParts.length > 1) {
                finalQuery = contentParts;
            }

            await agent.run(
                { threadId, workspaceId: "default", agentId: "assistant", orgId: promptContext?.orgId },
                finalQuery,
                {
                    model: resolveModelByRole("unified"),
                    systemPrompt: prompt,
                    promptContext,
                    maxIterations: 15
                }
            );
        });

    } catch (err: any) {
        if (err?.code === "WORKFLOW_CANCELLED" || isExecutionCancelled(threadId, promptContext?.workflowExecutionId)) {
            console.log(`[runLegalStream] Cancelled thread=${threadId}`);
            bus.emit_done();
            finishExecution(threadId, promptContext?.workflowExecutionId);
            return;
        }
        console.error(`[runLegalStream] ERROR for thread=${threadId}:`, err.message ?? err);
        console.error(`[runLegalStream] Stack:`, err.stack ?? "no stack");
        bus.emit_status("error", "error", err.message ?? "Unknown agent error", {
            code: err?.code || "LEGAL_STREAM_ERROR",
            retryable: err?.retryable !== false,
            ...(typeof err?.statusCode === "number" ? { statusCode: err.statusCode } : {}),
        });
    }

    bus.emit_done();
    finishExecution(threadId, promptContext?.workflowExecutionId);
}
