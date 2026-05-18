import { globalVFS } from "../middleware/filesystem";
import {
    buildOAArgumentDraftPrompt,
    buildOAClaimAmendmentPrompt,
    buildOALegalReasoningExtractionPrompt,
    buildOAFinalPackagePrompt,
} from "../prompts";
import { chatCompletion, chatCompletionStream, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { mapOaArtifactsToDualDocs, normalizeCanvasArtifacts, type CanvasArtifact } from "../oa-artifacts";
import { getBus } from "../stream/agent-bus";
import { searchKnowledgeBase } from "../rag/qdrant.service";

function getMaxDocumentContextChars(): number {
    const model = resolveModelByRole("drafting").toLowerCase();
    if (model.includes("claude") || model.includes("sonnet")) {
        return 100_000; // Safer margin for Claude's 200k token limit considering large output requests
    }
    return 260_000;
}

const MAX_HISTORY_CONTEXT_CHARS = 20_000;
const MAX_STAGE0_TEXT_FALLBACK_CHARS = 120_000;
const MAX_RAG_CONTEXT_CHARS = 45_000;
const MAX_RETRIEVAL_QUERIES = 4;
const OA_STAGE_TIMEOUT_MS = Number(process.env.OA_STAGE_TIMEOUT_MS || 360_000);
const OA_OPTIONS_BLOCK_PATTERN = /```json\s*:\s*oa_options\s*\n[\s\S]*?\n?\s*```/gi;
const OA_SELECTED_OPTION_BLOCK_PATTERN = /```json\s*:\s*oa_selected_option\s*\n([\s\S]*?)\n?\s*```/i;
const OA_DRAFT_FAILURE_TEXT = "这次 OA 正式起草没有完整生成";

const ALLOWED_OA_KINDS = new Set([
    "oa_opinion",
    "oa_claims",
    "strategy_memo",
    "document",
]);

type CoercedArtifact = CanvasArtifact & {
    rawKind?: string;
};

type GeminiFileRef = {
    uri: string;
    name?: string;
    mimeType: string;
    displayName?: string;
};

type Stage0Result = {
    report: any;
    retrievalContext: string;
    checklist: string[];
    usedGeminiFileRefs: boolean;
    geminiFileRefCount: number;
    retrievalQueries: string[];
};

function getFlowMindToday(): string {
    const timeZone = process.env.FLOWMIND_TIMEZONE || process.env.TZ || "Asia/Shanghai";
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    return year && month && day ? `${year}-${month}-${day}` : new Date().toISOString().slice(0, 10);
}

function cleanJsonText(raw: string): string {
    return raw
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .trim();
}

function parseJsonObject(raw: string): any {
    const cleaned = cleanJsonText(raw);
    try {
        return JSON.parse(cleaned);
    } catch {
        const start = cleaned.indexOf("{");
        const end = cleaned.lastIndexOf("}");
        if (start === -1 || end <= start) return null;
        try {
            return JSON.parse(cleaned.slice(start, end + 1));
        } catch {
            return null;
        }
    }
}

function stripOaOptionsBlocks(text: string): string {
    return text.replace(OA_OPTIONS_BLOCK_PATTERN, "").trim();
}

function normalizeNaturalLanguageQuotes(text: string): string {
    return text
        .replace(/"([^"\r\n]{1,160})"/g, "“$1”")
        .replace(/"/g, "”");
}

export function sanitizeOaDraftInputText(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    return normalizeNaturalLanguageQuotes(stripOaOptionsBlocks(text));
}

export function normalizeRiskMarkers(text: string): string {
    return text.replace(/\[\[risk:(safe|warn|danger)\]\]([\s\S]*?)\[\[\/risk\]\]/g, '<mark risk="$1">$2</mark>');
}

function normalizeGeminiFileRefs(value: unknown): GeminiFileRef[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((item: any): GeminiFileRef => ({
            uri: typeof item?.uri === "string" ? item.uri : "",
            name: typeof item?.name === "string" ? item.name : undefined,
            mimeType: typeof item?.mimeType === "string" ? item.mimeType : "",
            displayName: typeof item?.displayName === "string" ? item.displayName : undefined,
        }))
        .filter((item) => Boolean(item.uri && item.mimeType));
}

function normalizeSelectedOaOption(value: unknown): any | null {
    if (!value || typeof value !== "object") return null;
    const option = value as Record<string, any>;
    const selectedOption = option.selectedOption && typeof option.selectedOption === "object"
        ? option.selectedOption
        : option;
    const label = typeof selectedOption?.label === "string" ? selectedOption.label.trim() : "";
    const prompt = typeof selectedOption?.prompt === "string" ? selectedOption.prompt.trim() : "";
    const description = typeof selectedOption?.description === "string" ? selectedOption.description.trim() : "";
    if (!label && !prompt && !description) return null;
    return {
        question: typeof option.question === "string" ? option.question.trim() : undefined,
        id: typeof selectedOption?.id === "string" ? selectedOption.id.trim() : undefined,
        label,
        description,
        risk: typeof selectedOption?.risk === "string" ? selectedOption.risk.trim() : undefined,
        prompt,
    };
}

export function extractSelectedOaOption(value: unknown): any | null {
    if (value && typeof value === "object") {
        return normalizeSelectedOaOption(value);
    }
    const text = typeof value === "string" ? value : "";
    if (!text) return null;
    const match = text.match(OA_SELECTED_OPTION_BLOCK_PATTERN);
    if (!match?.[1]) return null;
    const parsed = parseJsonObject(match[1]);
    return normalizeSelectedOaOption(parsed);
}

function clipText(value: unknown, maxChars: number): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n\n...(内容过长，已截断供本阶段起草使用)...`;
}

function stringifyHistory(value: unknown): string {
    if (!Array.isArray(value)) return "";
    const rows = value
        .map((item: any) => {
            const role = typeof item?.role === "string" ? item.role : "unknown";
            const content = sanitizeOaDraftInputText(item?.content);
            if (!content || content.includes(OA_DRAFT_FAILURE_TEXT)) return "";
            return content ? `${role}: ${content}` : "";
        })
        .filter(Boolean);
    return clipText(rows.join("\n\n"), MAX_HISTORY_CONTEXT_CHARS);
}

export function coerceArgumentDraftFromPlainText(content: string): any | null {
    const text = sanitizeOaDraftInputText(content);
    if (!text) return null;
    return {
        stageFallback: true,
        fallbackReason: "argument_draft returned plain text instead of JSON",
        strategyBrief: {
            selectedRoute: "",
            coreFacts: [],
            constraints: [],
            planB: "",
            dependentClaimStrategy: "",
        },
        argumentWorksheets: [
            {
                claimNo: "",
                opinionType: "",
                feature: "",
                strength: 3,
                expectedExaminerReaction: "",
                supportingFacts: [],
                legalBasis: [],
                avoidStatements: [],
                argumentText: text,
            },
        ],
        coverageChecklist: ["argument_draft plain-text fallback was used"],
        needsClaimAmendment: true,
    };
}

export function coerceClaimAmendmentFromPlainText(content: string): any | null {
    const text = sanitizeOaDraftInputText(content);
    if (!text) return null;
    return {
        stageFallback: true,
        fallbackReason: "claim_amendment returned plain text instead of JSON",
        shouldAmendClaims: true,
        amendmentRationale: "claim_amendment plain-text fallback was used",
        basisReview: [],
        modifiedClaimsText: text,
        comparisonRows: [],
        consistencyRisks: [
            "Claim amendment stage returned plain text, so structured comparison rows were unavailable.",
        ],
    };
}

async function fetchDocumentContextFromIds(docIds: string[], parseMode: string, maxChars: number): Promise<string> {
    if (docIds.length === 0) return "";

    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const chunks: string[] = [];

    for (const docId of docIds) {
        try {
            const res = await fetch(`${apiGatewayUrl}/api/v1/internal/documents/${docId}/text?parseMode=${encodeURIComponent(parseMode || "default")}`);
            if (!res.ok) continue;
            const data = await res.json() as any;
            const text = typeof data?.text === "string" ? data.text.trim() : "";
            if (text) {
                chunks.push(`[附件文档: ${docId}]\n${text}`);
            }
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Failed to fetch document text for ${docId}: ${err?.message || err}`);
        }
    }

    return clipText(chunks.join("\n\n"), maxChars);
}

async function withStageTimeout<T>(stageName: string, work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<T>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`${stageName} timed out after ${OA_STAGE_TIMEOUT_MS}ms`));
                }, OA_STAGE_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function runJsonStage(stageName: string, systemPrompt: string, payload: Record<string, any>, maxTokens = 16384): Promise<any> {
    const messages: LLMMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(payload, null, 2) },
    ];

    const model = resolveModelByRole("drafting");
    console.log(`[draft_oa_reply] stage=${stageName} start model=${model} maxTokens=${maxTokens}`);

    const response = await withStageTimeout(
        stageName,
        chatCompletion(
            model,
            messages,
            undefined,
            maxTokens,
            0,
            { responseFormat: { type: "json_object" } }
        )
    );

    const finishReason = String(response.choices[0]?.finish_reason || "unknown");
    const raw = response.choices[0]?.message?.content;
    const content = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    const parsed = parseJsonObject(content);
    if (!parsed) {
        if (stageName === "argument_draft") {
            const fallback = coerceArgumentDraftFromPlainText(content);
            if (fallback) {
                console.warn(
                    `[draft_oa_reply] stage=${stageName} returned non-JSON; continuing with plain-text fallback (finish_reason=${finishReason}, chars=${content.length})`
                );
                return fallback;
            }
        }
        if (stageName === "claim_amendment") {
            const fallback = coerceClaimAmendmentFromPlainText(content);
            if (fallback) {
                console.warn(
                    `[draft_oa_reply] stage=${stageName} returned non-JSON; continuing with plain-text fallback (finish_reason=${finishReason}, chars=${content.length})`
                );
                return fallback;
            }
        }
        throw new Error(`${stageName} returned non-JSON content (finish_reason=${finishReason}, chars=${content.length})`);
    }
    console.log(`[draft_oa_reply] stage=${stageName} success finish_reason=${finishReason} chars=${content.length}`);
    return parsed;
}

function getStage0GeminiModel(): string {
    const configured = process.env.LEGAL_MODEL_OA_REASONING || process.env.LEGAL_MODEL_STAGE0 || "gemini/gemini-3.1-pro-preview";
    return configured.startsWith("gemini/") ? configured : `gemini/${configured}`;
}

async function runStage0WithGeminiFiles(payload: Record<string, any>, geminiFileRefs: GeminiFileRef[]): Promise<any> {
    const messages: LLMMessage[] = [
        { role: "system", content: buildOALegalReasoningExtractionPrompt() },
        { role: "user", content: JSON.stringify(payload, null, 2) },
    ];
    const response = await withStageTimeout(
        "stage0_legal_reasoning",
        chatCompletionStream(
            getStage0GeminiModel(),
            messages,
            undefined,
            32768,
            undefined,
            0,
            { geminiFileRefs }
        )
    );
    const raw = response.choices[0]?.message?.content;
    const content = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    const parsed = parseJsonObject(content);
    if (!parsed) {
        const finishReason = String(response.choices[0]?.finish_reason || "unknown");
        throw new Error(`stage0_legal_reasoning returned non-JSON content (finish_reason=${finishReason}, chars=${content.length})`);
    }
    return parsed;
}

async function runStage0WithTextFallback(payload: Record<string, any>): Promise<any> {
    const messages: LLMMessage[] = [
        { role: "system", content: buildOALegalReasoningExtractionPrompt() },
        { role: "user", content: JSON.stringify(payload, null, 2) },
    ];
    const response = await withStageTimeout(
        "stage0_legal_reasoning_text_fallback",
        chatCompletion(getStage0GeminiModel(), messages, undefined, 32768)
    );
    const raw = response.choices[0]?.message?.content;
    const content = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    const parsed = parseJsonObject(content);
    if (!parsed) {
        const finishReason = String(response.choices[0]?.finish_reason || "unknown");
        throw new Error(`stage0_legal_reasoning_text_fallback returned non-JSON content (finish_reason=${finishReason}, chars=${content.length})`);
    }
    return parsed;
}

function fallbackStage0Report(reason: string, payload: Record<string, any>, geminiFileRefs: GeminiFileRef[]): any {
    return {
        stage0Fallback: true,
        reason,
        selectedOptionUnderstanding: payload.selectedOaOption ?? payload.strategyInstruction ?? "",
        writingDirectives: [
            "Stage 0 未能完整生成结构化报告，后续阶段只能基于策略指令、会话上下文和可用 RAG 段落谨慎起草。",
            "证据不足的位置请明确标注为待核实，不要补造对比文件或说明书事实。",
        ],
        retrievalQueries: [
            "专利审查指南 创造性 组合动机 技术启示",
            "审查意见答复 创造性 区别特征 技术问题",
        ],
        stage0Checklist: buildStage0Checklist(geminiFileRefs, false, Boolean(payload.selectedOaOption)),
        openRisks: ["Stage 0 reasoning fallback was used."],
    };
}

function collectStringValues(value: unknown, out: string[] = []): string[] {
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed) out.push(trimmed);
        return out;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectStringValues(item, out);
        return out;
    }
    if (value && typeof value === "object") {
        for (const item of Object.values(value as Record<string, unknown>)) collectStringValues(item, out);
    }
    return out;
}

function extractRetrievalQueries(report: any, fallbackSeed: string): string[] {
    const rawQueries = Array.isArray(report?.retrievalQueries)
        ? report.retrievalQueries
        : Array.isArray(report?.retrieval_queries)
            ? report.retrieval_queries
            : [];
    const explicitQueries = collectStringValues(rawQueries);
    const candidates = explicitQueries.length > 0
        ? explicitQueries
        : collectStringValues(report?.combinationMotivationAnalysis).slice(0, 3)
            .concat(collectStringValues(report?.priorArtReasoning).slice(0, 3))
            .concat(fallbackSeed ? [fallbackSeed] : []);
    const seen = new Set<string>();
    const queries: string[] = [];
    for (const candidate of candidates) {
        const cleaned = candidate.replace(/\s+/g, " ").trim();
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        queries.push(cleaned.length > 220 ? cleaned.slice(0, 220) : cleaned);
        if (queries.length >= MAX_RETRIEVAL_QUERIES) break;
    }
    return queries.length > 0
        ? queries
        : ["专利审查指南 创造性 组合动机 技术启示", "审查意见答复 区别特征 技术效果"];
}

async function collectReasoningRagContext(report: any, fallbackSeed: string): Promise<{ context: string; queries: string[] }> {
    const queries = extractRetrievalQueries(report, fallbackSeed);
    const blocks: string[] = [];
    for (const query of queries) {
        const searches = [
            ["laws_collection", "法律/审查指南"],
            ["patents_collection", "专利/现有技术"],
        ] as const;
        for (const [collection, label] of searches) {
            try {
                const result = await searchKnowledgeBase(collection, query, 2);
                if (result.trim()) {
                    blocks.push(`【${label} RAG｜${query}】\n${result.trim()}`);
                }
            } catch (err: any) {
                console.warn(`[draft_oa_reply] RAG search failed collection=${collection} query=${query}: ${err?.message || err}`);
            }
        }
    }
    return {
        queries,
        context: clipText(blocks.join("\n\n"), MAX_RAG_CONTEXT_CHARS),
    };
}

function buildStage0Checklist(geminiFileRefs: GeminiFileRef[], usedGeminiFileRefs: boolean, hasSelectedOption: boolean): string[] {
    return [
        "1. orchestrator 已收到附件/文本上下文并传入 draft_oa_reply。",
        hasSelectedOption
            ? "2. draft_oa_reply 已收到完整策略 option 结构。"
            : "2. draft_oa_reply 未收到完整策略 option 结构，已使用 strategyInstruction 回退。",
        "3. Stage 0 已在 Stage 1-3 之前完成法律推理提取。",
        geminiFileRefs.length > 0
            ? `4. geminiFileRefs 链路已贯通：draft_oa_reply 收到 ${geminiFileRefs.length} 个引用，Stage 0 ${usedGeminiFileRefs ? "已使用 Gemini File API" : "未能使用 Gemini File API，已回退"}。`
            : "4. geminiFileRefs 链路检查完成：本次没有可用 Gemini 文件引用，Stage 0 使用文本回退。",
    ];
}

export function buildOaDraftingContextFromReasoning(report: any, retrievalContext: string, checklist: string[]): string {
    return [
        "【Stage 0 法律推理结构化报告】",
        JSON.stringify(report ?? {}, null, 2),
        "",
        "【Stage 0 链路检查清单】",
        checklist.join("\n"),
        "",
        "【RAG 段落（由 Stage 0 retrievalQueries 检索，仅作法律与技术大方向参考）】",
        retrievalContext || "未检索到可用 RAG 段落；请仅基于 Stage 0 报告谨慎起草。",
    ].join("\n");
}

async function runStage0Reasoning(payload: Record<string, any>, geminiFileRefs: GeminiFileRef[]): Promise<Stage0Result> {
    let report: any | null = null;
    let usedGeminiFileRefs = false;
    const stage0Payload = {
        ...payload,
        documentContextFallback: geminiFileRefs.length > 0
            ? "(Gemini File API references are attached to this Stage 0 call; raw document text is intentionally not duplicated here.)"
            : clipText(payload.documentContext, MAX_STAGE0_TEXT_FALLBACK_CHARS),
        documentContext: undefined,
        stage0InputChecklist: buildStage0Checklist(geminiFileRefs, geminiFileRefs.length > 0, Boolean(payload.selectedOaOption)),
    };

    if (geminiFileRefs.length > 0) {
        try {
            report = await runStage0WithGeminiFiles(stage0Payload, geminiFileRefs);
            usedGeminiFileRefs = true;
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Stage 0 Gemini File API failed: ${err?.message || err}`);
        }
    }

    if (!report) {
        try {
            report = await runStage0WithTextFallback({
                ...stage0Payload,
                documentContextFallback: clipText(payload.documentContext, MAX_STAGE0_TEXT_FALLBACK_CHARS),
            });
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Stage 0 text fallback failed: ${err?.message || err}`);
            report = fallbackStage0Report(err?.message || "unknown Stage 0 failure", stage0Payload, geminiFileRefs);
        }
    }

    const retrieval = await collectReasoningRagContext(
        report,
        [
            sanitizeOaDraftInputText(payload.strategyInstruction),
            sanitizeOaDraftInputText(payload.currentUserRequest),
        ].filter(Boolean).join(" ")
    );
    const checklist = buildStage0Checklist(geminiFileRefs, usedGeminiFileRefs, Boolean(payload.selectedOaOption));
    return {
        report,
        retrievalContext: retrieval.context,
        retrievalQueries: retrieval.queries,
        checklist,
        usedGeminiFileRefs,
        geminiFileRefCount: geminiFileRefs.length,
    };
}

function rowsToMarkdownTable(rows: any[]): string {
    if (!Array.isArray(rows) || rows.length === 0) return "";
    const header = "| 权利要求/对应特征 | 原文本 | 修改后文本 | 修改依据（精准到页/段/图） | 修改目的 |\n|---|---|---|---|---|";
    const body = rows.map((row: any) => {
        const cells = [
            row?.claimOrFeature,
            row?.originalText,
            row?.modifiedText,
            row?.supportingReference,
            row?.modificationPurpose,
        ].map((cell) => normalizeRiskMarkers(String(cell ?? "")).replace(/\n/g, "<br>").replace(/\|/g, "\\|"));
        return `| ${cells.join(" | ")} |`;
    });
    return [header, ...body].join("\n");
}

function sanitizeKind(kind: unknown, title: string): string {
    const raw = typeof kind === "string" ? kind.trim() : "";

    // Graceful degradation: if LLM still outputs comparison_table (model inertia),
    // merge it into oa_opinion rather than silently discarding or mis-categorizing.
    if (raw === "comparison_table") return "oa_opinion";

    if (ALLOWED_OA_KINDS.has(raw)) return raw;

    if (title.includes("对照") || title.includes("对比表")) return "oa_opinion";
    if (title.includes("权利要求")) return "oa_claims";
    if (title.includes("自查") || title.includes("一致性")) return "strategy_memo";
    if (title.includes("意见陈述") || title.includes("答复")) return "oa_opinion";
    return "document";
}

function isComparisonArtifact(artifact: CoercedArtifact): boolean {
    const rawKind = String(artifact.rawKind || "").trim().toLowerCase();
    const title = artifact.title || "";
    return rawKind === "comparison_table"
        || rawKind.includes("comparison")
        || title.includes("对照")
        || title.includes("对比表");
}

/** Anchor marker that the prompt instructs the LLM to place inside oa_opinion content.
 *  We use it to locate the exact insertion point for the comparison table. */
const COMPARISON_TABLE_ANCHOR = "<!-- COMPARISON_TABLE_HERE -->";
const COMPARISON_TABLE_HEADER = "| 权利要求/对应特征 | 原文本 | 修改后文本 | 修改依据（精准到页/段/图） | 修改目的 |";

/**
 * Insert `tableMarkdown` into `content` at the anchor position.
 * If the anchor is missing, fall back to inserting right after the "修改概览" heading.
 * Last resort: append to the end.
 */
function insertTableAtAnchor(content: string, tableMarkdown: string): string {
    // 1. Anchor-based insertion (ideal)
    if (content.includes(COMPARISON_TABLE_ANCHOR)) {
        return content.replace(COMPARISON_TABLE_ANCHOR, tableMarkdown);
    }

    // 2. Heuristic: find the end of the "修改概览" section
    const overviewHeadingIdx = content.indexOf("修改概览");
    if (overviewHeadingIdx !== -1) {
        // Find the next "##" or "###" heading after 修改概览 to locate section boundary
        const afterOverview = content.slice(overviewHeadingIdx);
        const nextHeadingMatch = afterOverview.match(/\n#{2,3}\s/);
        if (nextHeadingMatch && nextHeadingMatch.index != null) {
            const insertPos = overviewHeadingIdx + nextHeadingMatch.index;
            return content.slice(0, insertPos) + "\n\n" + tableMarkdown + "\n" + content.slice(insertPos);
        }
    }

    // 3. Last resort: append
    return content + "\n\n" + tableMarkdown;
}

function stripComparisonTableAnchor(content: string): string {
    return content.split(COMPARISON_TABLE_ANCHOR).join("").trim();
}

function buildComparisonTableBlock(amendmentPlan: any): string {
    const table = rowsToMarkdownTable(amendmentPlan?.comparisonRows);
    return table ? `### 修改对照表\n\n${table}` : "";
}

function ensureComparisonTableInOpinion(content: string, tableBlock: string): string {
    if (!tableBlock) return stripComparisonTableAnchor(content);
    if (content.includes(COMPARISON_TABLE_HEADER)) return stripComparisonTableAnchor(content);
    return insertTableAtAnchor(content, tableBlock);
}

/**
 * Merge former comparison_table artifacts whose kind resolved to oa_opinion
 * into the single canonical oa_opinion artifact.
 */
function mergeComparisonArtifactsIntoOpinion(artifacts: CoercedArtifact[]): CanvasArtifact[] {
    const opinionIdx = artifacts.findIndex(a => a.kind === "oa_opinion" && !isComparisonArtifact(a));
    if (opinionIdx === -1) return artifacts.filter(a => !isComparisonArtifact(a));

    const merged: CanvasArtifact[] = [];
    let opinionContent = artifacts[opinionIdx]!.content;

    for (let i = 0; i < artifacts.length; i++) {
        if (i === opinionIdx) {
            merged.push(artifacts[i]!);
            continue;
        }
        const a = artifacts[i]!;
        if (isComparisonArtifact(a)) {
            opinionContent = insertTableAtAnchor(opinionContent, a.content);
            continue;
        }
        merged.push(a);
    }

    merged[merged.findIndex(a => a.kind === "oa_opinion")]!.content = opinionContent;
    return merged;
}

function injectComparisonRowsIntoOpinion(artifacts: CanvasArtifact[], amendmentPlan: any): CanvasArtifact[] {
    const tableBlock = buildComparisonTableBlock(amendmentPlan);
    return artifacts.map((artifact) => {
        if (artifact.kind !== "oa_opinion") {
            return {
                ...artifact,
                content: stripComparisonTableAnchor(artifact.content),
            };
        }

        return {
            ...artifact,
            content: ensureComparisonTableInOpinion(artifact.content, tableBlock),
        };
    });
}

function extractArgumentText(argumentDraft: any): string {
    return Array.isArray(argumentDraft?.argumentWorksheets)
        ? argumentDraft.argumentWorksheets
            .map((item: any) => String(item?.argumentText || "").trim())
            .filter(Boolean)
            .join("\n\n")
        : "";
}

function buildFallbackOpinion(argumentText: string): CanvasArtifact | null {
    if (!argumentText) return null;
    return {
        id: "oa_opinion",
        title: "意见陈述书",
        kind: "oa_opinion",
        content: argumentText,
    };
}

export function coerceArtifacts(finalPackage: any, argumentDraft: any, amendmentPlan: any): CanvasArtifact[] {
    const argumentText = extractArgumentText(argumentDraft);
    const rawArtifacts = Array.isArray(finalPackage?.artifacts) ? finalPackage.artifacts : [];
    const artifacts: CoercedArtifact[] = rawArtifacts.map((artifact: any, index: number) => {
        const title = String(artifact?.title || `OA 文档 ${index + 1}`).trim();
        const rawKind = String(artifact?.kind || "").trim();
        return {
            id: String(artifact?.id || `oa_artifact_${index + 1}`),
            title,
            kind: sanitizeKind(rawKind, title),
            content: normalizeRiskMarkers(String(artifact?.content || "").trim()),
            rawKind,
        };
    });

    // Fold accidental comparison_table artifacts into oa_opinion, then inject the
    // canonical comparison table from the second-stage amendment plan.
    const mergedArtifacts = mergeComparisonArtifactsIntoOpinion(artifacts);
    const artifactsWithComparisonTable = injectComparisonRowsIntoOpinion(mergedArtifacts, amendmentPlan);
    const normalized = normalizeCanvasArtifacts(artifactsWithComparisonTable);
    if (normalized.length > 0) {
        const hasOpinion = normalized.some((artifact) => artifact.kind === "oa_opinion");
        if (hasOpinion) return normalized;

        const fallbackOpinion = buildFallbackOpinion(argumentText);
        return fallbackOpinion
            ? normalizeCanvasArtifacts(injectComparisonRowsIntoOpinion([fallbackOpinion, ...normalized], amendmentPlan))
            : normalized;
    }

    // --- Fallback path: build artifacts from raw stage outputs ---
    const fallbackArtifacts: CanvasArtifact[] = [];
    const fallbackOpinion = buildFallbackOpinion(argumentText);
    if (fallbackOpinion) fallbackArtifacts.push(fallbackOpinion);

    if (amendmentPlan?.shouldAmendClaims && typeof amendmentPlan?.modifiedClaimsText === "string" && amendmentPlan.modifiedClaimsText.trim()) {
        fallbackArtifacts.push({
            id: "oa_claims",
            title: "权利要求书替换页",
            kind: "oa_claims",
            content: normalizeRiskMarkers(amendmentPlan.modifiedClaimsText.trim()),
        });
    }

    const tableBlock = buildComparisonTableBlock(amendmentPlan);
    if (tableBlock) {
        const opinionArtifact = fallbackArtifacts.find(a => a.id === "oa_opinion");
        if (opinionArtifact) {
            opinionArtifact.content = ensureComparisonTableInOpinion(opinionArtifact.content, tableBlock);
        }
    }

    return normalizeCanvasArtifacts(injectComparisonRowsIntoOpinion(fallbackArtifacts, amendmentPlan));
}

function writeOaCanvasArtifacts(artifacts: CanvasArtifact[]) {
    const payload = {
        intent: "oa_drafting",
        artifacts,
    };
    globalVFS.write("canvas_artifacts.json", JSON.stringify(payload, null, 2));

    const mapped = mapOaArtifactsToDualDocs(artifacts);
    globalVFS.write("opinion_response.txt", mapped.opinionResponse);
    globalVFS.write("claims_amendment.txt", mapped.claimsAmendment);
    return mapped;
}

export const draft_oa_reply = {
    name: "draft_oa_reply",
    description: "Drafts a formal patent Office Action reply through staged LLM calls: argument text, claim amendment plan, then final structured canvas artifacts.",
    execute: async (args: Record<string, any>) => {
        const strategyInstruction = sanitizeOaDraftInputText(args.strategyInstruction || args.query || args.content || "");
        if (!strategyInstruction) {
            return { error: "strategyInstruction is required for OA drafting." };
        }

        try {
            const bus = typeof args.__threadId === "string" ? getBus(args.__threadId) : null;
            const attachmentDocIds = Array.isArray(args.__attachmentDocIds)
                ? args.__attachmentDocIds.filter((id: any): id is string => typeof id === "string" && id.length > 0)
                : [];
            const geminiFileRefs = normalizeGeminiFileRefs(args.__geminiFileRefs);
            const currentUserRequest = sanitizeOaDraftInputText(args.__currentUserQuery);
            const selectedOaOption = normalizeSelectedOaOption(args.selectedOption)
                ?? extractSelectedOaOption(args.strategyInstruction)
                ?? extractSelectedOaOption(args.__currentUserQuery);
            const parseMode = String(args.__parseMode || "default");
            const maxDocChars = getMaxDocumentContextChars();
            let rawDocumentContext = clipText(args.__documentContext, maxDocChars);
            if (!rawDocumentContext && attachmentDocIds.length > 0) {
                rawDocumentContext = await fetchDocumentContextFromIds(attachmentDocIds, parseMode, maxDocChars);
            }

            const stage0Input = {
                strategyInstruction,
                selectedOaOption,
                caseNotes: sanitizeOaDraftInputText(args.caseNotes),
                currentUserRequest,
                conversationContext: stringifyHistory(args.__structuredHistory),
                documentContext: rawDocumentContext,
                today: getFlowMindToday(),
            };

            bus?.emit_status("drafter", "working", "正在提取 OA 法律推理结构...");
            console.log(`[draft_oa_reply] stage=stage0_legal_reasoning start geminiFileRefs=${geminiFileRefs.length} selectedOption=${Boolean(selectedOaOption)}`);
            const stage0 = await runStage0Reasoning(stage0Input, geminiFileRefs);
            console.log(`[draft_oa_reply] stage=stage0_legal_reasoning success usedGeminiFileRefs=${stage0.usedGeminiFileRefs} ragQueries=${stage0.retrievalQueries.length}`);
            globalVFS.write("oa_stage0_reasoning_report.json", JSON.stringify(stage0.report, null, 2));
            globalVFS.write("oa_stage0_context.json", JSON.stringify({
                checklist: stage0.checklist,
                usedGeminiFileRefs: stage0.usedGeminiFileRefs,
                geminiFileRefCount: stage0.geminiFileRefCount,
                retrievalQueries: stage0.retrievalQueries,
                retrievalContextChars: stage0.retrievalContext.length,
            }, null, 2));

            const payloadBase = {
                ...stage0Input,
                legalReasoningReport: stage0.report,
                selectedOaOption,
                retrievalContext: stage0.retrievalContext,
                stage0Checklist: stage0.checklist,
                stage0GeminiFileRefs: {
                    received: stage0.geminiFileRefCount,
                    usedInStage0: stage0.usedGeminiFileRefs,
                },
                documentContext: buildOaDraftingContextFromReasoning(stage0.report, stage0.retrievalContext, stage0.checklist),
            };

            bus?.emit_status("drafter", "working", "正在起草 OA 争辩理由...");
            const argumentDraft = await runJsonStage("argument_draft", buildOAArgumentDraftPrompt(), payloadBase, 32768);
            globalVFS.write("oa_argument_draft.json", JSON.stringify(argumentDraft, null, 2));

            bus?.emit_status("drafter", "working", "正在核查权利要求修改方案...");
            const amendmentPlan = await runJsonStage(
                "claim_amendment",
                buildOAClaimAmendmentPrompt(),
                {
                    ...payloadBase,
                    argumentDraft,
                },
                32768
            );
            globalVFS.write("oa_claim_amendment_plan.json", JSON.stringify(amendmentPlan, null, 2));

            const stageFallbackArtifacts = coerceArtifacts({}, argumentDraft, amendmentPlan);
            if (stageFallbackArtifacts.length > 0) {
                bus?.emit_status("drafter", "working", "已形成 OA 阶段性初稿，正在做最终整合校验...");
                bus?.emit_canvas_intent("oa_drafting");
                writeOaCanvasArtifacts(stageFallbackArtifacts);
            }

            bus?.emit_status("drafter", "working", "正在整合最终 OA 交付包...");
            let finalPackage: any | null = null;
            let finalPackageFallbackReason = "";
            try {
                finalPackage = await runJsonStage(
                    "final_package",
                    buildOAFinalPackagePrompt(),
                    {
                        ...payloadBase,
                        argumentDraft,
                        amendmentPlan,
                    },
                    65536
                );
                globalVFS.write("oa_final_package.json", JSON.stringify(finalPackage, null, 2));
            } catch (err: any) {
                finalPackageFallbackReason = err?.message || String(err);
                console.warn(
                    `[draft_oa_reply] stage=final_package failed; using stage fallback canvas: ${finalPackageFallbackReason}`
                );
                globalVFS.write("oa_final_package.json", JSON.stringify({
                    stageFallback: true,
                    reason: finalPackageFallbackReason,
                }, null, 2));
            }

            const artifacts = finalPackage
                ? coerceArtifacts(finalPackage, argumentDraft, amendmentPlan)
                : stageFallbackArtifacts;
            if (artifacts.length === 0) {
                return { error: "OA drafting pipeline produced no canvas artifacts." };
            }

            const mapped = writeOaCanvasArtifacts(artifacts);

            return {
                status: "drafted",
                intent: "oa_drafting",
                artifactCount: artifacts.length,
                titles: artifacts.map((artifact) => artifact.title),
                mappedOaDocs: {
                    opinion: Boolean(mapped.opinionResponse),
                    claims: Boolean(mapped.claimsAmendment),
                },
                stages: {
                    argument: true,
                    amendment: true,
                    integration: !finalPackageFallbackReason,
                },
                fallback: finalPackageFallbackReason
                    ? { stage: "final_package", reason: finalPackageFallbackReason }
                    : undefined,
            };
        } catch (err: any) {
            return { error: `OA drafting pipeline failed: ${err?.message || err}` };
        }
    },
};
