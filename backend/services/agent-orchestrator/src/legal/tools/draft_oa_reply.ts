import { globalVFS } from "../middleware/filesystem";
import {
    buildOALegalReasoningExtractionPrompt,
    buildOATextArgumentQualityInstructions,
    buildOATextOpinionDraftPrompt,
    buildOATextClaimAmendmentPrompt,
    buildOATextFinalQualityInstructions,
    buildMapStagePrompt,
    buildReduceStagePrompt,
    buildOAMapEvidenceSystemPrompt,
    buildOAReduceEvidenceSystemPrompt,
    buildOATextIncrementalArgumentPrompt,
    buildOATextIncrementalClaimsPrompt,
    buildOAQualityRevisionPrompt,
} from "../prompts";
import * as crypto from "node:crypto";
import { chatCompletion, chatCompletionStream, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { mapOaArtifactsToDualDocs, normalizeCanvasArtifacts, type CanvasArtifact } from "../oa-artifacts";
import { getBus } from "../stream/agent-bus";
import { searchKnowledgeBaseWithEvidence, ensureVectorCollection, getEmbedding, qdrant } from "../rag/qdrant.service";
import { throwIfExecutionCancelled } from "../stream/cancellation";

function getMaxDocumentContextChars(): number {
    return 2_000_000;
}

const MAX_HISTORY_CONTEXT_CHARS = 20_000;
const MAX_DOWNSTREAM_HISTORY_CONTEXT_CHARS = Number(process.env.OA_DOWNSTREAM_HISTORY_CONTEXT_CHARS || 8_000);
const MAX_RAG_CONTEXT_CHARS = 45_000;
const MAX_RETRIEVAL_QUERIES = 4;
const OA_STAGE_TIMEOUT_MS = Number(process.env.OA_STAGE_TIMEOUT_MS || 360_000);
const MIN_FINAL_OPINION_CHARS = Number(process.env.OA_FINAL_OPINION_MIN_CHARS || 6_000);
const OA_OPTIONS_BLOCK_PATTERN = /```json\s*:\s*oa_options\s*\n[\s\S]*?\n?\s*```/gi;
const OA_SELECTED_OPTION_BLOCK_PATTERN = /```json\s*:\s*oa_selected_option\s*\n([\s\S]*?)\n?\s*```/i;
const OA_DRAFT_FAILURE_TEXT = "这次 OA 正式起草没有完整生成";
export const OA_TRUNCATION_MARKER = "\n\n...(内容过长，已截断供本阶段起草使用)...";

const ALLOWED_OA_KINDS = new Set([
    "oa_opinion",
    "oa_claims",
    "strategy_memo",
    "document",
]);

function createContentHash(value: string): string {
    return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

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
    status: "success" | "degraded";
    errors: Array<{ code: string; message: string }>;
    retrievalContext: string;
    ragStatus: "success" | "degraded" | "failed";
    ragErrors: Array<{ collection: string; query: string; message: string }>;
    checklist: string[];
    usedGeminiFileRefs: boolean;
    geminiFileRefCount: number;
    retrievalQueries: string[];
    ragDiagnostics: Array<Record<string, unknown>>;
};

type OaFinalOpinionQualityReview = {
    shouldExpand: boolean;
    reasons: string[];
    revisionReasons: string[];
    reviewReasons: string[];
    advisories: string[];
    metrics: {
        finalChars: number;
        argumentChars: number;
        headingCount: number;
        hasPriorArtMarkers: boolean;
        hasCombinationReasoning: boolean;
        hasClaimAmendmentBasis: boolean;
        hasConclusion: boolean;
        hasCodeFence: boolean;
        hasResponseMatrix: boolean;
        hasCurrentClaimVersionCheck: boolean;
        hasApplicationMetadataCheck: boolean;
        hasDeadlineCheck: boolean;
        hasNoticeCheck: boolean;
        hasItemByItemCoverageCheck: boolean;
        hasNoNewMatterCheck: boolean;
        hasReplacementPageCheck: boolean;
        hasAmendmentComparisonCheck: boolean;
        hasCitationAccuracyCheck: boolean;
    };
};

type OaEvidenceValidation = {
    status: "verified" | "needs_review";
    anchorCount: number;
    verifiedAnchorCount: number;
    errors: Array<{
        matrixIndex: number;
        field: "evidence" | "specificationBasis";
        anchorIndex: number;
        code: string;
        message: string;
    }>;
};

function normalizeEvidenceText(value: unknown): string {
    return String(value || "").split(/\s+/).join("").trim();
}

function extractIndexedDocumentText(rawContext: string, document: any, documentIndex: any[]): string {
    const ordinal = documentIndex.findIndex((entry) => String(entry?.docId || "") === String(document?.docId || ""));
    const header = `[DOCUMENT ${ordinal + 1}: ${String(document?.filename || "")}]`;
    const headerStart = rawContext.indexOf(header);
    if (headerStart < 0) return "";
    const contentStart = rawContext.indexOf("\n", headerStart + header.length);
    if (contentStart < 0) return "";
    const nextHeader = rawContext.indexOf("\n[DOCUMENT ", contentStart + 1);
    return rawContext.slice(contentStart + 1, nextHeader < 0 ? rawContext.length : nextHeader).trim();
}

function extractEvidenceRange(documentText: string, document: any, anchor: any): string {
    const pageNumber = Number(anchor?.pageNumber);
    if (Number.isFinite(pageNumber)) {
        const page = Array.isArray(document?.pages)
            ? document.pages.find((item: any) => Number(item?.pageNumber) === pageNumber)
            : null;
        if (!page) return "";
        const marker = `<§§FM_PAGE:${pageNumber}§§>`;
        const markerStart = documentText.indexOf(marker);
        if (markerStart >= 0) {
            const start = markerStart + marker.length;
            const end = documentText.indexOf("<§§FM_PAGE:", start);
            return documentText.slice(start, end < 0 ? documentText.length : end);
        }
        return documentText.slice(Number(page.start || 0), Number(page.end || documentText.length));
    }
    const sectionId = String(anchor?.sectionId || "").trim();
    if (sectionId) {
        const section = Array.isArray(document?.sections)
            ? document.sections.find((item: any) => String(item?.id || "") === sectionId)
            : null;
        if (!section) return "";
        return documentText.slice(Number(section.start || 0), Number(section.end || documentText.length));
    }
    return "";
}

export function validateStage0EvidenceAnchors(report: any, documentIndex: any[], rawContext: string): OaEvidenceValidation {
    const matrix = Array.isArray(report?.responseMatrix) ? report.responseMatrix : [];
    const errors: OaEvidenceValidation["errors"] = [];
    let anchorCount = 0;
    let verifiedAnchorCount = 0;
    matrix.forEach((item: any, matrixIndex: number) => {
        (["evidence", "specificationBasis"] as const).forEach((field) => {
            const anchors = Array.isArray(item?.[field]) ? item[field] : [];
            if (anchors.length === 0) {
                errors.push({ matrixIndex, field, anchorIndex: -1, code: "EVIDENCE_ANCHOR_MISSING", message: `${field} has no evidence anchor.` });
                return;
            }
            anchors.forEach((anchor: any, anchorIndex: number) => {
                anchorCount += 1;
                if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) {
                    errors.push({ matrixIndex, field, anchorIndex, code: "EVIDENCE_ANCHOR_UNSTRUCTURED", message: "Evidence must include docId, page/section and quote." });
                    return;
                }
                const docId = String(anchor.docId || "").trim();
                const filename = String(anchor.filename || "").trim();
                const quote = normalizeEvidenceText(anchor.quote);
                const document = documentIndex.find((entry: any) => String(entry?.docId || "") === docId);
                if (!document) {
                    errors.push({ matrixIndex, field, anchorIndex, code: "EVIDENCE_DOCUMENT_UNKNOWN", message: `Unknown document id: ${docId || "(empty)"}.` });
                    return;
                }
                if (filename && filename !== String(document.filename || "")) {
                    errors.push({ matrixIndex, field, anchorIndex, code: "EVIDENCE_FILENAME_MISMATCH", message: `Filename does not match document ${docId}.` });
                    return;
                }
                const documentText = extractIndexedDocumentText(rawContext, document, documentIndex);
                const rangeText = extractEvidenceRange(documentText, document, anchor);
                if (!rangeText) {
                    errors.push({ matrixIndex, field, anchorIndex, code: "EVIDENCE_RANGE_UNKNOWN", message: "Page or section does not exist in the document index." });
                    return;
                }
                if (quote.length < 8 || !normalizeEvidenceText(rangeText).includes(quote)) {
                    errors.push({ matrixIndex, field, anchorIndex, code: "EVIDENCE_QUOTE_NOT_FOUND", message: "Quoted text was not found in the cited page or section." });
                    return;
                }
                verifiedAnchorCount += 1;
            });
        });
    });
    if (matrix.length === 0) {
        errors.push({ matrixIndex: -1, field: "evidence", anchorIndex: -1, code: "RESPONSE_MATRIX_MISSING", message: "Response matrix is missing." });
    }
    return {
        status: errors.length === 0 && anchorCount > 0 ? "verified" : "needs_review",
        anchorCount,
        verifiedAnchorCount,
        errors,
    };
}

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

import { parseJsonObject } from "../utils/json";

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
    return `${text.slice(0, maxChars)}${OA_TRUNCATION_MARKER}`;
}

function clipTextPreservingEdges(value: unknown, maxChars: number): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length <= maxChars) return text;
    const marker = "\n\n...(中间内容已省略；本阶段仍保留文档开头和末尾供核对)...\n\n";
    const available = Math.max(0, maxChars - marker.length);
    const headChars = Math.ceil(available * 0.68);
    const tailChars = Math.max(0, available - headChars);
    return `${text.slice(0, headChars)}${marker}${tailChars > 0 ? text.slice(-tailChars) : ""}`.trim();
}

function stringifyHistory(value: unknown, maxChars = MAX_HISTORY_CONTEXT_CHARS): string {
    if (!Array.isArray(value)) return "";
    const rows = value
        .map((item: any) => {
            const role = typeof item?.role === "string" ? item.role : "unknown";
            const content = sanitizeOaDraftInputText(item?.content);
            if (!content || content.includes(OA_DRAFT_FAILURE_TEXT)) return "";
            return content ? `${role}: ${content}` : "";
        })
        .filter(Boolean);
    return clipText(rows.join("\n\n"), maxChars);
}

function isClaudeLikeDraftingModel(): boolean {
    const model = resolveModelByRole("drafting").toLowerCase();
    return model.includes("claude") || model.includes("sonnet");
}

function getRagContextCharBudget(): number {
    const configured = Number(process.env.OA_RAG_CONTEXT_CHARS || 0);
    if (configured > 0) return configured;
    return MAX_RAG_CONTEXT_CHARS;
}

function getStageSourceContextCharBudget(stageName: "argument_draft" | "claim_amendment" | "final_opinion"): number {
    const configured = Number(process.env.OA_DOWNSTREAM_SOURCE_CONTEXT_CHARS || 0);
    if (configured > 0) return configured;
    if (stageName === "argument_draft") return 120_000;
    if (stageName === "claim_amendment") return 90_000;
    return 80_000;
}

export function estimateTokenCount(text: string): number {
    let tokens = 0;
    for (let i = 0; i < text.length; i++) {
        const charCode = text.charCodeAt(i);
        if (charCode >= 0x4e00 && charCode <= 0x9fff) {
            tokens += 1.5;
        } else {
            tokens += 0.35;
        }
    }
    return Math.ceil(tokens);
}

interface DocBlock {
    header: string;
    content: string;
    role: "oa" | "claims" | "spec" | "prior_art" | "other";
    tier: number;
}

export function classifyBlock(header: string, content: string): { role: DocBlock["role"], tier: number } {
    const lowerHeader = header.toLowerCase();
    const lowerContent = lowerHeader + "\n" + content.toLowerCase();
    
    // Tier 1: OA
    if (
        lowerHeader.includes("审查意见") || lowerHeader.includes("通知书") || 
        lowerHeader.includes("office action") || lowerHeader.includes("oa") || 
        lowerHeader.includes("驳回") || lowerHeader.includes("opinion")
    ) {
        return { role: "oa", tier: 1 };
    }
    
    // Tier 2: Claims & Spec
    if (lowerHeader.includes("权利要求") || lowerHeader.includes("claim")) {
        return { role: "claims", tier: 2 };
    }
    if (
        lowerHeader.includes("说明书") || lowerHeader.includes("specification") || 
        lowerHeader.includes("description") || lowerHeader.includes("本申请")
    ) {
        return { role: "spec", tier: 2 };
    }
    
    // Tier 3: Cited Prior Art
    if (
        lowerHeader.includes("d1") || lowerHeader.includes("d2") || lowerHeader.includes("d3") || 
        lowerHeader.includes("对比文件") || lowerHeader.includes("现有技术") ||
        lowerContent.includes("d1") || lowerContent.includes("d2") || lowerContent.includes("对比文件1")
    ) {
        return { role: "prior_art", tier: 3 };
    }
    
    // Default fallback keywords check in content
    if (lowerContent.includes("权利要求")) {
        return { role: "claims", tier: 2 };
    }
    if (lowerContent.includes("审查意见") || lowerContent.includes("通知书")) {
        return { role: "oa", tier: 1 };
    }
    
    return { role: "other", tier: 4 };
}

export async function runMapReduceContextExtraction(
    docText: string,
    queries: string[],
    sessionId: string,
    maxChars = 60000
): Promise<string> {
    if (!docText.trim() || queries.length === 0) return "";
    
    // 1. Chunk document context into ~10,000-character blocks
    const chunks: string[] = [];
    const chunkSize = 10000;
    const overlap = 1000;
    let start = 0;
    while (start < docText.length) {
        let end = Math.min(start + chunkSize, docText.length);
        if (end < docText.length) {
            const nextNewline = docText.indexOf("\n", end - 100);
            if (nextNewline !== -1 && nextNewline < end + 100) {
                end = nextNewline + 1;
            }
        }
        const chunk = docText.slice(start, end).trim();
        if (chunk) chunks.push(chunk);
        start += chunkSize - overlap;
    }

    const mapModel = resolveModelByRole("intent") || "gemini/gemini-3.5-flash"; // Lightweight model
    const cap = 5; // Concurrency cap

    const validMapped: string[] = [];

    // Run Map phase in parallel batches of size cap to avoid rate limits
    for (let i = 0; i < chunks.length; i += cap) {
        const batch = chunks.slice(i, i + cap);
        const mapPromises = batch.map(async (chunk, batchIdx) => {
            const prompt = buildMapStagePrompt(chunk, queries);
            try {
                const res = await chatCompletion(
                    mapModel,
                    [
                        { role: "system", content: buildOAMapEvidenceSystemPrompt() },
                        { role: "user", content: prompt }
                    ],
                    undefined,
                    1024
                );
                const content = res.choices?.[0]?.message?.content;
                return typeof content === "string" ? content : "";
            } catch (err: any) {
                console.warn(`[Map-Reduce] Map chunk ${i + batchIdx} failed: ${err.message}`);
                return "";
            }
        });

        const batchResults = await Promise.allSettled(mapPromises);
        for (const r of batchResults) {
            if (r.status === "fulfilled" && r.value) {
                validMapped.push(r.value);
            }
        }
    }

    if (validMapped.length === 0) return "";

    // 3. Reduce stage using main model
    const reducePrompt = buildReduceStagePrompt(validMapped);
    try {
        const mainModel = resolveModelByRole("unified");
        const res = await chatCompletion(
            mainModel,
            [
                { role: "system", content: buildOAReduceEvidenceSystemPrompt() },
                { role: "user", content: reducePrompt }
            ],
            undefined,
            4096
        );
        const content = res.choices?.[0]?.message?.content;
        const reduced = typeof content === "string" ? content : "";
        return clipText(reduced, maxChars);
    } catch (err: any) {
        console.warn(`[Map-Reduce] Reduce failed: ${err.message}`);
        return clipText(validMapped.join("\n\n"), maxChars);
    }
}

export function assembleBudgetedContext(
    tier1OA: string[],
    tier2Claims: string[],
    specContext: string,
    retrievedSecondary: string,
    maxBudget: number
): string {
    const oaText = tier1OA.join("\n\n").trim();
    const claimsText = tier2Claims.join("\n\n").trim();
    
    const tier12Length = oaText.length + (oaText.length && claimsText.length ? 2 : 0) + claimsText.length;
    
    if (tier12Length >= maxBudget) {
        console.warn(`[draft_oa_reply] Tier 1+2 length (${tier12Length}) exceeds budget (${maxBudget}). Allocating pro-rata.`);
        const overhead = (oaText.length > 0 ? OA_TRUNCATION_MARKER.length : 0) + 
                         (claimsText.length > 0 ? OA_TRUNCATION_MARKER.length : 0) + 
                         (oaText.length > 0 && claimsText.length > 0 ? 2 : 0);
        const available = Math.max(10, maxBudget - overhead);
        const minFloor = Math.max(5, Math.floor(available * 0.05));
        const oaBudget = Math.max(minFloor, Math.floor(available * (oaText.length / (tier12Length || 1))));
        const claimsBudget = Math.max(minFloor, available - oaBudget);
        
        const clippedOa = clipText(oaText, oaBudget);
        const clippedClaims = clipText(claimsText, claimsBudget);
        const joined = [clippedOa, clippedClaims].filter(Boolean).join("\n\n");
        return joined.length > maxBudget ? joined.slice(0, maxBudget) : joined;
    }
    
    let remainingBudget = maxBudget - tier12Length;
    
    const specTarget = Math.min(specContext.length, Math.floor(remainingBudget * 0.6));
    const clippedSpec = clipText(specContext, specTarget);
    
    remainingBudget -= clippedSpec.length;
    if (clippedSpec.length > 0) remainingBudget -= 2;
    
    const clippedSecondary = clipText(retrievedSecondary, Math.max(0, remainingBudget));
    
    return [
        oaText,
        claimsText,
        clippedSpec,
        clippedSecondary
    ].filter((t) => t.trim().length > 0).join("\n\n").trim();
}

function getTextStageMaxTokens(stageName: "argument_draft" | "claim_amendment" | "final_opinion"): number {
    const configured = Number(process.env.OA_TEXT_STAGE_MAX_TOKENS || 0);
    if (configured > 0) return configured;
    if (!isClaudeLikeDraftingModel()) {
        return stageName === "final_opinion" ? 65_536 : 32_768;
    }
    return stageName === "claim_amendment" ? 16_384 : 24_576;
}

function combinePromptParts(...parts: string[]): string {
    return parts.map((part) => part.trim()).filter(Boolean).join("\n\n");
}

function splitDocumentContextBlocks(context: string): string[] {
    const text = context.trim();
    if (!text) return [];
    const parts = text.split(/\n\n(?=\[[^\]\r\n]{1,240}\]\n)/g);
    return parts.map(part => part.trim()).filter(Boolean);
}

export function buildOriginalEvidenceContext(rawDocumentContext: string, maxChars: number): string {
    const text = rawDocumentContext.trim();
    if (!text || maxChars <= 0) return "";
    const blocks = splitDocumentContextBlocks(text);
    if (blocks.length <= 1) {
        return clipTextPreservingEdges(text, maxChars);
    }

    const separatorBudget = Math.max(0, (blocks.length - 1) * 2);
    const perBlockBudget = Math.max(1, Math.floor((maxChars - separatorBudget) / blocks.length));
    const clippedBlocks = blocks.map((block) => clipTextPreservingEdges(block, perBlockBudget));
    return clippedBlocks.join("\n\n").trim();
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

function cleanGeneratedDraftText(value: unknown): string {
    let text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    const fenced = text.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i);
    if (fenced?.[1]) text = fenced[1].trim();
    return stripOaOptionsBlocks(text).trim();
}

function flattenSectionList(sections: any[]): string {
    return sections
        .map((section: any) => {
            const heading = String(section?.heading || section?.title || "").trim();
            const paragraphs = Array.isArray(section?.paragraphs)
                ? section.paragraphs.map((item: any) => String(item || "").trim()).filter(Boolean)
                : [];
            const body = paragraphs.join("\n\n");
            if (!heading) return body;
            return [`### ${heading}`, body].filter(Boolean).join("\n\n");
        })
        .filter(Boolean)
        .join("\n\n");
}

function extractArtifactContentByKind(artifacts: any[], kindTokens: string[]): string {
    for (const artifact of artifacts) {
        const kind = String(artifact?.kind || "").toLowerCase();
        const id = String(artifact?.id || "").toLowerCase();
        const title = String(artifact?.title || "").toLowerCase();
        if (kindTokens.some((token) => kind.includes(token) || id.includes(token) || title.includes(token))) {
            const content = cleanGeneratedDraftText(artifact?.content);
            if (content) return content;
        }
    }
    return "";
}

function extractLooseStringField(raw: string, fields: string[]): string {
    for (const field of fields) {
        const marker = `"${field}"`;
        const markerIdx = raw.indexOf(marker);
        if (markerIdx === -1) continue;
        const colonIdx = raw.indexOf(":", markerIdx + marker.length);
        if (colonIdx === -1) continue;
        const quoteIdx = raw.indexOf('"', colonIdx + 1);
        if (quoteIdx === -1) continue;
        let value = raw.slice(quoteIdx + 1).trim();
        value = value.replace(/"\s*[,}]\s*[\s\S]*$/m, "").trim();
        value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
        if (value) return value;
    }
    return "";
}

function extractKnownStageText(raw: string, stageName: string): string {
    const cleaned = cleanGeneratedDraftText(raw);
    const parsed = parseJsonObject(cleaned);
    if (parsed) {
        if (stageName === "argument_draft") {
            return cleanGeneratedDraftText(
                extractArgumentText(parsed) ||
                flattenSectionList(parsed.argumentSections || parsed.sections || []) ||
                parsed.argumentText ||
                parsed.opinionText ||
                parsed.content
            );
        }
        if (stageName === "claim_amendment") {
            return cleanGeneratedDraftText(
                parsed.modifiedClaimsText ||
                parsed.claimsText ||
                parsed.claimAmendmentText ||
                extractArtifactContentByKind(parsed.artifacts || [], ["claim", "amendment"]) ||
                parsed.content
            );
        }
        if (stageName === "final_opinion") {
            return cleanGeneratedDraftText(
                parsed.opinionText ||
                parsed.finalOpinion ||
                parsed.content ||
                extractArtifactContentByKind(parsed.artifacts || [], ["oa_opinion", "opinion", "response", "argument"])
            );
        }
    }

    const loose = stageName === "argument_draft"
        ? extractLooseStringField(cleaned, ["argumentText", "opinionText", "content"])
        : stageName === "claim_amendment"
            ? extractLooseStringField(cleaned, ["modifiedClaimsText", "claimsText", "content"])
            : extractLooseStringField(cleaned, ["opinionText", "finalOpinion", "content"]);
    return cleanGeneratedDraftText(loose || cleaned);
}

function looksLikeRawJson(text: string): boolean {
    const trimmed = text.trim();
    return trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("```json");
}

export function buildArgumentDraftFromText(content: string): any | null {
    const text = cleanGeneratedDraftText(content);
    if (!text) return null;
    return {
        stageMode: "text",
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
        coverageChecklist: ["argument_draft text stage completed"],
        needsClaimAmendment: true,
    };
}

function shouldIncludeClaimAmendment(text: string): boolean {
    const normalized = text.trim();
    if (!normalized) return false;
    if (/^NO_CLAIM_AMENDMENT\b/i.test(normalized)) return false;
    if (normalized.length < 300 && /不(?:需要|作|进行)?修改|无需修改|无须修改|没有修改|保持不变/.test(normalized)) return false;
    
    if (/^(?:#\s*)?意见陈述书/i.test(normalized) && normalized.includes("尊敬的审查员")) {
        const hasClaimIndicator = /(?:权利要求\s*\d+|第\s*\d+\s*项权利要求|\bClaim\s*\d+|[项第]\s*\d+\s*项?)/i.test(normalized);
        if (!hasClaimIndicator) {
            return false;
        }
    }
    return true;
}

export function buildClaimAmendmentFromText(content: string): any {
    const text = cleanGeneratedDraftText(content);
    const shouldAmendClaims = shouldIncludeClaimAmendment(text);
    return {
        stageMode: "text",
        shouldAmendClaims,
        amendmentRationale: shouldAmendClaims
            ? "Claim amendment text stage completed"
            : cleanGeneratedDraftText(text.replace(/^NO_CLAIM_AMENDMENT\b[:：]?\s*/i, "")) || "No claim amendment is needed for this route.",
        basisReview: [],
        modifiedClaimsText: shouldAmendClaims ? text : "",
        comparisonRows: [],
        riskNotes: [],
    };
}

function buildQualityMemo(stage0: Stage0Result, argumentDraft: any, amendmentPlan: any, integrationComplete: boolean): string {
    const argumentChars = extractArgumentText(argumentDraft).length;
    const claimsChars = String(amendmentPlan?.modifiedClaimsText || "").trim().length;
    const checklist = stage0.checklist.map((item) => `- [x] ${item}`).join("\n");
    return [
        "## 一致性与形式合规自查",
        "",
        checklist,
        "",
        `- [x] 争辩正文已生成，约 ${argumentChars} 字符。`,
        amendmentPlan?.shouldAmendClaims
            ? `- [x] 权利要求修改稿已生成，约 ${claimsChars} 字符；正式提交前仍需逐字核对原说明书/原权利要求依据。`
            : "- [x] 当前路线未生成权利要求修改稿。",
        integrationComplete
            ? "- [x] 最终意见陈述书整理阶段已完成。"
            : "- [ ] 最终整理阶段未完成，当前画布保留阶段正文。",
    ].filter(Boolean).join("\n");
}

function countMarkdownHeadings(text: string): number {
    return (text.match(/^#{2,4}\s/gm) || []).length;
}

function containsAny(text: string, needles: string[]): boolean {
    return needles.some((needle) => text.includes(needle));
}

export function assessFinalOpinionQuality(
    finalOpinionText: string,
    argumentDraft: any,
    amendmentPlan: any,
    stage0Report?: any,
): OaFinalOpinionQualityReview {
    const text = cleanGeneratedDraftText(finalOpinionText);
    const argumentText = extractArgumentText(argumentDraft);
    const shouldAmendClaims = Boolean(amendmentPlan?.shouldAmendClaims);
    const responseMatrix = Array.isArray(stage0Report?.responseMatrix) ? stage0Report.responseMatrix : [];
    const hasVerifiedStatus = (value: any, allowNotApplicable = false) => {
        const status = String(value?.status || "").trim();
        return status === "verified" || (allowNotApplicable && status === "not_applicable");
    };
    const applicationInfo = stage0Report?.applicationInfo || {};
    const formalValidation = stage0Report?.formalValidation || {};
    const enforceCaseChecks = Boolean(stage0Report);
    const deadline = applicationInfo.replyDeadline || {};
    const deadlineKind = String(deadline.kind || "").trim();
    const deadlineDerivation = deadline.derivation || {};
    const hasVerifiedDeadline = hasVerifiedStatus(deadline) && (
        (deadlineKind === "original_fact" && Boolean(String(deadline.evidence || "").trim()))
        || (
            deadlineKind === "derived"
            && Boolean(String(deadlineDerivation.inputDate || "").trim())
            && Boolean(String(deadlineDerivation.inputEvidence || "").trim())
            && Boolean(String(deadlineDerivation.ruleId || "").trim())
            && Boolean(String(deadlineDerivation.ruleVersion || "").trim())
            && Array.isArray(deadlineDerivation.steps)
            && deadlineDerivation.steps.length > 0
        )
    );
    const metrics = {
        finalChars: text.length,
        argumentChars: argumentText.length,
        headingCount: countMarkdownHeadings(text),
        hasPriorArtMarkers: /\bD[1-9]\b/.test(text) || containsAny(text, ["对比文件", "审查员"]),
        hasCombinationReasoning: containsAny(text, ["组合动机", "结合启示", "结合动机", "技术启示", "事后诸葛亮"]),
        hasClaimAmendmentBasis: !shouldAmendClaims || containsAny(text, ["修改依据", "修改目的", "不超范围", "第三十三条", "33条"]),
        hasConclusion: containsAny(text, ["结论", "授权", "授予专利权", "恳请审查员"]),
        hasCodeFence: text.includes("```"),
        hasResponseMatrix: !enforceCaseChecks || responseMatrix.length > 0,
        hasCurrentClaimVersionCheck: !enforceCaseChecks || hasVerifiedStatus(stage0Report?.currentClaimVersion),
        hasApplicationMetadataCheck: !enforceCaseChecks || hasVerifiedStatus(applicationInfo.applicationNo),
        hasDeadlineCheck: !enforceCaseChecks || hasVerifiedDeadline,
        hasNoticeCheck: !enforceCaseChecks || hasVerifiedStatus(applicationInfo.noticeNo) || hasVerifiedStatus(applicationInfo.issueDate),
        hasItemByItemCoverageCheck: !enforceCaseChecks || hasVerifiedStatus(formalValidation.allRejectionPointsCovered),
        hasNoNewMatterCheck: !enforceCaseChecks || hasVerifiedStatus(formalValidation.noNewMatter),
        hasReplacementPageCheck: !enforceCaseChecks || hasVerifiedStatus(formalValidation.replacementPages, true),
        hasAmendmentComparisonCheck: !enforceCaseChecks || hasVerifiedStatus(formalValidation.amendmentComparison, true),
        hasCitationAccuracyCheck: !enforceCaseChecks || hasVerifiedStatus(formalValidation.citationAccuracy),
    };
    const revisionReasons: string[] = [];
    const reviewReasons: string[] = [];
    const advisories: string[] = [];

    if (metrics.finalChars < MIN_FINAL_OPINION_CHARS) {
        advisories.push(`final opinion is shorter than the soft ${MIN_FINAL_OPINION_CHARS}-char drafting target`);
    }
    if (metrics.headingCount < 6) {
        advisories.push("final opinion may benefit from more structured argument sections");
    }
    if (!metrics.hasPriorArtMarkers) {
        advisories.push("final opinion lacks explicit prior-art/examiner markers; confirm whether this OA contains a prior-art rejection");
    }
    if (!metrics.hasCombinationReasoning) {
        advisories.push("final opinion lacks combination-motivation reasoning; confirm whether inventive step is at issue");
    }
    if (!metrics.hasClaimAmendmentBasis) {
        revisionReasons.push("final opinion lacks claim-amendment basis discussion");
    }
    if (!metrics.hasConclusion) {
        advisories.push("final opinion lacks a clear conclusion/allowance request");
    }
    if (metrics.hasCodeFence) {
        revisionReasons.push("final opinion contains code fences");
    }
    if (!metrics.hasResponseMatrix) reviewReasons.push("claim-rejection-evidence-response-amendment-basis matrix is missing");
    if (!metrics.hasCurrentClaimVersionCheck) reviewReasons.push("current claim version is not verified");
    if (!metrics.hasApplicationMetadataCheck) reviewReasons.push("application number is not verified");
    if (!metrics.hasDeadlineCheck) reviewReasons.push("reply deadline is not verified");
    if (!metrics.hasNoticeCheck) reviewReasons.push("notice number or issue date is not verified");
    if (!metrics.hasItemByItemCoverageCheck) reviewReasons.push("item-by-item rejection coverage is not verified");
    if (!metrics.hasNoNewMatterCheck) reviewReasons.push("no-new-matter check is not verified");
    if (!metrics.hasReplacementPageCheck) reviewReasons.push("replacement-page requirement is not verified");
    if (!metrics.hasAmendmentComparisonCheck) reviewReasons.push("amendment comparison is not verified");
    if (!metrics.hasCitationAccuracyCheck) reviewReasons.push("evidence citations are not verified against indexed source pages/sections");
    const reasons = [...revisionReasons, ...reviewReasons];

    return {
        shouldExpand: revisionReasons.length > 0,
        reasons,
        revisionReasons,
        reviewReasons,
        advisories,
        metrics,
    };
}

function buildTextStageArtifacts(opinionText: string, amendmentPlan: any, qualityMemo: string): CanvasArtifact[] {
    const artifacts: CanvasArtifact[] = [];
    const opinion = cleanGeneratedDraftText(opinionText);
    if (opinion) {
        artifacts.push({
            id: "oa_opinion",
            title: "意见陈述书",
            kind: "oa_opinion",
            content: normalizeRiskMarkers(opinion),
        });
    }
    if (amendmentPlan?.shouldAmendClaims && typeof amendmentPlan?.modifiedClaimsText === "string" && amendmentPlan.modifiedClaimsText.trim()) {
        artifacts.push({
            id: "oa_claims",
            title: "权利要求书替换页",
            kind: "oa_claims",
            content: normalizeRiskMarkers(amendmentPlan.modifiedClaimsText.trim()),
        });
    }
    if (qualityMemo.trim()) {
        artifacts.push({
            id: "strategy_memo",
            title: "一致性与形式合规自查",
            kind: "strategy_memo",
            content: qualityMemo.trim(),
        });
    }
    return normalizeCanvasArtifacts(artifacts);
}

async function fetchDocumentContextFromIds(docIds: string[], parseMode: string): Promise<{
    text: string;
    status: "success" | "degraded" | "failed";
    failures: Array<{ docId: string; message: string }>;
}> {
    if (docIds.length === 0) return { text: "", status: "failed", failures: [] };

    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const chunks: string[] = [];
    const failures: Array<{ docId: string; message: string }> = [];

    for (const docId of docIds) {
        try {
            const res = await fetch(`${apiGatewayUrl}/api/v1/internal/documents/${docId}/text?parseMode=${encodeURIComponent(parseMode || "default")}`);
            if (!res.ok) {
                failures.push({ docId, message: `Document read returned HTTP ${res.status}` });
                continue;
            }
            const data = await res.json() as any;
            const text = typeof data?.text === "string" ? data.text.trim() : "";
            if (text) {
                chunks.push(`[附件文档: ${docId}]\n${text}`);
            } else failures.push({ docId, message: "Document read returned empty text" });
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Failed to fetch document text for ${docId}: ${err?.message || err}`);
            failures.push({ docId, message: String(err?.message || err) });
        }
    }

    return {
        text: chunks.join("\n\n"),
        status: chunks.length === 0 ? "failed" : failures.length > 0 ? "degraded" : "success",
        failures,
    };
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

async function runTextStage(stageName: "argument_draft" | "claim_amendment" | "final_opinion", systemPrompt: string, payload: Record<string, any>, maxTokens = 16384, onChunk?: (text: string) => void): Promise<string> {
    const messages: LLMMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(payload, null, 2), cache_control: { type: "ephemeral" } },
    ];

    const model = resolveModelByRole("drafting");
    console.log(`[draft_oa_reply] stage=${stageName} start model=${model} maxTokens=${maxTokens} mode=text (streaming)`);

    const response = await withStageTimeout(
        stageName,
        chatCompletionStream(model, messages, undefined, maxTokens, onChunk, 0)
    );

    const finishReason = String(response.choices[0]?.finish_reason || "unknown");
    const raw = response.choices[0]?.message?.content;
    const content = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    const text = extractKnownStageText(content, stageName);
    if (!text || looksLikeRawJson(text)) {
        throw new Error(`${stageName} returned JSON-like content instead of usable Markdown (finish_reason=${finishReason}, chars=${content.length})`);
    }
    console.log(`[draft_oa_reply] stage=${stageName} success finish_reason=${finishReason} chars=${text.length} mode=text`);
    return text;
}

function getStage0GeminiModel(): string {
    const configured = process.env.LEGAL_MODEL_OA_REASONING || process.env.LEGAL_MODEL_STAGE0 || "gemini/gemini-3.1-pro-preview";
    return configured.startsWith("gemini/") ? configured : `gemini/${configured}`;
}

export function parseStage0StructuredReport(content: string, finishReason: string, stageName: string): any {
    const parsed = parseJsonObject(content);
    if (!parsed) {
        throw new Error(`${stageName} returned non-JSON content (finish_reason=${finishReason}, chars=${content.length})`);
    }
    return parsed;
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
    return parseStage0StructuredReport(content, String(response.choices[0]?.finish_reason || "unknown"), "stage0_legal_reasoning");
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
    return parseStage0StructuredReport(content, String(response.choices[0]?.finish_reason || "unknown"), "stage0_legal_reasoning_text_fallback");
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

async function collectReasoningRagContext(report: any, fallbackSeed: string): Promise<{
    context: string;
    queries: string[];
    status: "success" | "degraded" | "failed";
    errors: Array<{ collection: string; query: string; message: string }>;
    diagnostics: Array<Record<string, unknown>>;
}> {
    const queries = extractRetrievalQueries(report, fallbackSeed);
    const blocks: string[] = [];
    const errors: Array<{ collection: string; query: string; message: string }> = [];
    let successfulSearches = 0;
    let relevantHits = 0;
    let provenanceComplete = true;
    const diagnostics: Array<Record<string, unknown>> = [];
    const minimumPoints: Record<string, number> = {
        laws_collection: Math.max(1, Number(process.env.OA_RAG_MIN_LAW_POINTS || 20)),
        patents_collection: Math.max(1, Number(process.env.OA_RAG_MIN_PATENT_POINTS || 20)),
    };
    const minimumScore = Number(process.env.OA_RAG_MIN_SCORE || 0.35);
    for (const query of queries) {
        const searches = [
            ["laws_collection", "法律/审查指南"],
            ["patents_collection", "专利/现有技术"],
        ] as const;
        for (const [collection, label] of searches) {
            try {
                const result = await searchKnowledgeBaseWithEvidence(collection, query, 2);
                const requiredPoints = minimumPoints[collection] ?? 1;
                successfulSearches += 1;
                const acceptedHits = result.hits.filter(hit => hit.score >= minimumScore);
                relevantHits += acceptedHits.length;
                const collectionReady = result.pointsCount >= requiredPoints;
                const hitsHaveProvenance = acceptedHits.every(hit => Boolean(hit.source && hit.version));
                provenanceComplete = provenanceComplete && hitsHaveProvenance;
                diagnostics.push({
                    collection,
                    query,
                    pointsCount: result.pointsCount,
                    minimumPoints: requiredPoints,
                    collectionReady,
                    returnedHits: result.hits.length,
                    acceptedHits: acceptedHits.length,
                    minimumScore,
                    provenanceComplete: hitsHaveProvenance,
                });
                if (acceptedHits.length > 0) {
                    blocks.push(`【${label} RAG｜${query}】\n${acceptedHits.map(hit => [
                        `[${hit.source || "来源待核实"}｜版本 ${hit.version || "待核实"}｜${hit.locator || hit.id}｜score=${hit.score.toFixed(3)}]`,
                        hit.text,
                    ].join("\n")).join("\n\n")}`);
                }
            } catch (err: any) {
                console.warn(`[draft_oa_reply] RAG search failed collection=${collection} query=${query}: ${err?.message || err}`);
                errors.push({ collection, query, message: String(err?.message || err) });
            }
        }
    }
    const collectionCoverageReady = diagnostics.length > 0 && diagnostics.every(item => item.collectionReady === true);
    return {
        queries,
        context: clipText(blocks.join("\n\n"), getRagContextCharBudget()),
        status: successfulSearches === 0 || relevantHits === 0
            ? "failed"
            : errors.length > 0 || !collectionCoverageReady || !provenanceComplete
                ? "degraded"
                : "success",
        errors,
        diagnostics,
    };
}

function buildStage0Checklist(geminiFileRefs: GeminiFileRef[], usedGeminiFileRefs: boolean, hasSelectedOption: boolean): string[] {
    return [
        "1. 已读取并纳入本次 OA 所需的附件/文本上下文。",
        hasSelectedOption
            ? "2. 已确认用户选择的答复策略，并按该路线组织正式起草。"
            : "2. 已根据当前策略说明进入正式起草；建议提交前再次确认答复路线。",
        "3. 已先完成驳回意见、对比文件和争辩路径的法律推理提取。",
        geminiFileRefs.length > 0
            ? `4. 已核对 ${geminiFileRefs.length} 份原文引用，${usedGeminiFileRefs ? "并优先用于事实提取" : "必要时以解析文本补足事实依据"}。`
            : "4. 已核对原文读取方式，本次使用解析文本作为事实依据。",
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
    const errors: Array<{ code: string; message: string }> = [];
    const stage0Payload = {
        ...payload,
        documentContextFallback: geminiFileRefs.length > 0
            ? "(Gemini File API references are attached to this Stage 0 call; raw document text is intentionally not duplicated here.)"
            : String(payload.documentContext || ""),
        documentContext: undefined,
        stage0InputChecklist: buildStage0Checklist(geminiFileRefs, geminiFileRefs.length > 0, Boolean(payload.selectedOaOption)),
    };

    if (geminiFileRefs.length > 0) {
        try {
            report = await runStage0WithGeminiFiles(stage0Payload, geminiFileRefs);
            usedGeminiFileRefs = true;
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Stage 0 Gemini File API failed: ${err?.message || err}`);
            errors.push({ code: "STAGE0_GEMINI_FAILED", message: String(err?.message || err) });
        }
    }

    if (!report) {
        try {
            report = await runStage0WithTextFallback({
                ...stage0Payload,
                documentContextFallback: String(payload.documentContext || ""),
            });
        } catch (err: any) {
            console.warn(`[draft_oa_reply] Stage 0 text fallback failed: ${err?.message || err}`);
            errors.push({ code: "STAGE0_TEXT_FAILED", message: String(err?.message || err) });
        }
    }

    if (!report) {
        const failure = new Error(`Stage 0 failed without a verifiable structured report: ${errors.map(error => error.message).join("; ")}`) as Error & { code?: string };
        failure.code = "STAGE0_FAILED";
        throw failure;
    }

    const documentIndex = Array.isArray(payload.documentIndex) ? payload.documentIndex : [];
    const evidenceValidation = validateStage0EvidenceAnchors(report, documentIndex, String(payload.documentContext || ""));
    report.formalValidation = report.formalValidation && typeof report.formalValidation === "object"
        ? report.formalValidation
        : {};
    report.formalValidation.citationAccuracy = {
        status: evidenceValidation.status,
        evidence: evidenceValidation.status === "verified"
            ? `${evidenceValidation.verifiedAnchorCount}/${evidenceValidation.anchorCount} evidence anchors matched indexed source ranges.`
            : `${evidenceValidation.errors.length} evidence anchor validation error(s).`,
    };
    report.evidenceValidation = evidenceValidation;
    if (evidenceValidation.status !== "verified") {
        errors.push({
            code: "STAGE0_EVIDENCE_INVALID",
            message: `${evidenceValidation.errors.length} Stage 0 evidence anchor(s) could not be verified.`,
        });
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
        status: errors.length > 0 ? "degraded" : "success",
        errors,
        retrievalContext: retrieval.context,
        ragStatus: retrieval.status,
        ragErrors: retrieval.errors,
        retrievalQueries: retrieval.queries,
        ragDiagnostics: retrieval.diagnostics,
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
        artifacts: artifacts.map((artifact) => ({
            ...artifact,
            status: artifact.status ?? "complete",
        })),
    };
    globalVFS.write("canvas_artifacts.json", JSON.stringify(payload, null, 2));

    const mapped = mapOaArtifactsToDualDocs(artifacts);
    globalVFS.write("opinion_response.txt", mapped.opinionResponse);
    globalVFS.write("claims_amendment.txt", mapped.claimsAmendment);
    return mapped;
}

function buildOaProgressArtifact(
    id: string,
    title: string,
    kind: string,
    content: string,
    status: CanvasArtifact["status"],
    progressLabel: string,
): CanvasArtifact {
    return {
        id,
        title,
        kind,
        content,
        status,
        progressLabel,
    };
}

function writeOaDraftFailureArtifact(reason: string) {
    const detail = reason.trim() || "OA drafting failed before a usable draft was produced.";
    writeOaCanvasArtifacts([
        buildOaProgressArtifact(
            "oa_draft_failure",
            "OA 起草未完成",
            "document",
            `OA 正式答复文件没有完整生成。\n\n原因：${detail}`,
            "complete",
            "OA 起草未完成，请重试或补充更完整的审查意见文件。"
        ),
    ]);
}

function buildOaStageArtifacts(
    stageArtifacts: CanvasArtifact[],
    statusById: Record<string, CanvasArtifact["status"]>,
    labelById: Record<string, string>,
): CanvasArtifact[] {
    return stageArtifacts.map((artifact) => ({
        ...artifact,
        status: statusById[artifact.id] ?? "streaming",
        progressLabel: labelById[artifact.id],
    }));
}

export const draft_oa_reply = {
    name: "draft_oa_reply",
    description: "Drafts one formal patent Office Action opinion, a claim amendment plan when needed, and a deterministic quality review.",
    execute: async (args: Record<string, any>) => {
        const strategyInstruction = sanitizeOaDraftInputText(args.strategyInstruction || args.query || args.content || "");
        if (!strategyInstruction) {
            return { error: "strategyInstruction is required for OA drafting." };
        }
        const bus = typeof args.__threadId === "string" ? getBus(args.__threadId) : null;
        const assertActive = () => {
            if (typeof args.__threadId === "string") {
                throwIfExecutionCancelled(args.__threadId, args.__workflowExecutionId);
            }
        };

        try {
            assertActive();
            const existingOpinion = globalVFS.read("opinion_response.txt") || "";
            const existingClaims = globalVFS.read("claims_amendment.txt") || "";
            const attachmentDocIds = Array.isArray(args.__attachmentDocIds)
                ? args.__attachmentDocIds.filter((id: any): id is string => typeof id === "string" && id.length > 0)
                : [];
            const geminiFileRefs = normalizeGeminiFileRefs(args.__geminiFileRefs);
            const currentUserRequest = sanitizeOaDraftInputText(args.__currentUserQuery);
            const selectedOaOption = normalizeSelectedOaOption(args.selectedOption)
                ?? extractSelectedOaOption(args.strategyInstruction)
                ?? extractSelectedOaOption(args.__currentUserQuery);
            const parseMode = String(args.__parseMode || "default");
            const suppliedCoverage = args.__oaCoverageManifest && typeof args.__oaCoverageManifest === "object"
                ? args.__oaCoverageManifest as Record<string, any>
                : null;
            let rawDocumentContext = typeof args.__documentContext === "string" ? args.__documentContext.trim() : "";
            let fileReadStatus: "success" | "degraded" | "failed" = suppliedCoverage?.status === "failed"
                ? "failed"
                : suppliedCoverage?.status === "degraded"
                    ? "degraded"
                    : rawDocumentContext
                        ? "success"
                        : "failed";
            let fileReadFailures = Array.isArray(suppliedCoverage?.failures) ? suppliedCoverage.failures : [];
            if (!rawDocumentContext && attachmentDocIds.length > 0) {
                const fetched = await fetchDocumentContextFromIds(attachmentDocIds, parseMode);
                rawDocumentContext = fetched.text;
                fileReadStatus = fetched.status;
                fileReadFailures = fetched.failures;
            }
            bus?.emit_workflow_stage("oa_file_read", fileReadStatus, {
                expectedDocumentCount: attachmentDocIds.length,
                readableDocumentCount: Number(suppliedCoverage?.readableDocumentCount || (rawDocumentContext ? attachmentDocIds.length : 0)),
                failures: fileReadFailures,
            });
            if (fileReadStatus === "failed" || !rawDocumentContext) {
                const failure = new Error("OA drafting stopped because no verifiable attachment text was available.") as Error & { code?: string };
                failure.code = "OA_FILE_READ_FAILED";
                throw failure;
            }

            const stage0Input = {
                strategyInstruction,
                selectedOaOption,
                caseNotes: sanitizeOaDraftInputText(args.caseNotes),
                currentUserRequest,
                conversationContext: stringifyHistory(args.__structuredHistory),
                documentContext: rawDocumentContext,
                documentIndex: Array.isArray(args.__oaDocumentIndex) ? args.__oaDocumentIndex : [],
                coverageManifest: suppliedCoverage,
                today: getFlowMindToday(),
            };

            bus?.emit_status("drafter", "working", "正在提取 OA 法律推理结构...");
            bus?.emit_canvas_intent("oa_drafting");
            writeOaCanvasArtifacts([
                buildOaProgressArtifact(
                    "oa_opinion",
                    "意见陈述书",
                    "oa_opinion",
                    "",
                    "streaming",
                    "正在提取 OA 法律推理结构..."
                ),
            ]);
            console.log(`[draft_oa_reply] stage=stage0_legal_reasoning start geminiFileRefs=${geminiFileRefs.length} selectedOption=${Boolean(selectedOaOption)}`);
            bus?.emit_workflow_stage("oa_stage0", "running", {
                documentChars: rawDocumentContext.length,
                indexedDocumentCount: Array.isArray(args.__oaDocumentIndex) ? args.__oaDocumentIndex.length : 0,
            });
            const stage0 = await runStage0Reasoning(stage0Input, geminiFileRefs);
            assertActive();
            bus?.emit_workflow_stage("oa_stage0", stage0.status, { errors: stage0.errors });
            bus?.emit_workflow_stage("oa_rag", stage0.ragStatus, {
                queryCount: stage0.retrievalQueries.length,
                contextChars: stage0.retrievalContext.length,
                errors: stage0.ragErrors,
                diagnostics: stage0.ragDiagnostics,
            });
            console.log(`[draft_oa_reply] stage=stage0_legal_reasoning ${stage0.status} usedGeminiFileRefs=${stage0.usedGeminiFileRefs} ragStatus=${stage0.ragStatus} ragQueries=${stage0.retrievalQueries.length}`);
            globalVFS.write("oa_stage0_reasoning_report.json", JSON.stringify(stage0.report, null, 2));
            globalVFS.write("oa_evidence_validation.json", JSON.stringify(stage0.report?.evidenceValidation || {}, null, 2));
            const downstreamHistoryContext = stringifyHistory(args.__structuredHistory, MAX_DOWNSTREAM_HISTORY_CONTEXT_CHARS);

            const currentSessionId = args.__threadId || args.sessionId || "global_session";
            const estimatedTokens = estimateTokenCount(rawDocumentContext);
            const isUnderWatermark = estimatedTokens < 800_000;
            
            let downstreamOriginalEvidenceContext: {
                argument_draft: string;
                claim_amendment: string;
                final_opinion: string;
            };

            if (isUnderWatermark) {
                console.log(`[draft_oa_reply] [SITUATION_A_TRIGGERED] Session=${currentSessionId} estimatedTokens=${estimatedTokens} < 800000. Using 100% full context.`);
                downstreamOriginalEvidenceContext = {
                    argument_draft: rawDocumentContext,
                    claim_amendment: rawDocumentContext,
                    final_opinion: rawDocumentContext,
                };
            } else {
                console.log(`[draft_oa_reply] [SITUATION_B_TRIGGERED] Session=${currentSessionId} estimatedTokens=${estimatedTokens} >= 800000. Running tier-based RAG.`);
                try {
                    const queries = stage0.retrievalQueries || [];
                    const blocks = splitDocumentContextBlocks(rawDocumentContext);
                    
                    const tier1OA: string[] = [];
                    const tier2Claims: string[] = [];
                    const tier2Spec: string[] = [];
                    const tier3PriorArt: string[] = [];
                    const tier4Other: string[] = [];

                    for (const block of blocks) {
                        const headerMatch = block.match(/^\[([^\]\r\n]{1,240})\]\n/);
                        const header = (headerMatch && headerMatch[1]) ? headerMatch[1] : "unknown_block";
                        const content = headerMatch ? block.slice(headerMatch[0].length).trim() : block;
                        const { role } = classifyBlock(header, content);
                        if (role === "oa") {
                            tier1OA.push(block);
                        } else if (role === "claims") {
                            tier2Claims.push(block);
                        } else if (role === "spec") {
                            tier2Spec.push(block);
                        } else if (role === "prior_art") {
                            tier3PriorArt.push(block);
                        } else {
                            tier4Other.push(block);
                        }
                    }

                    // For extremely long specification, index and retrieve relevant parts
                    let specContext = tier2Spec.join("\n\n");
                    const specTokens = estimateTokenCount(specContext);
                    if (specTokens > 100_000) {
                        specContext = await runMapReduceContextExtraction(specContext, queries, currentSessionId, 50_000);
                    }

                    // Retrieve relevant chunks from Tier 3 Prior Art and Tier 4 Others
                    const secondaryText = [...tier3PriorArt, ...tier4Other].join("\n\n");
                    const retrievedSecondary = await runMapReduceContextExtraction(secondaryText, queries, currentSessionId, 45_000);

                    // Assemble the condensed context using prioritized budget allocation
                    downstreamOriginalEvidenceContext = {
                        argument_draft: assembleBudgetedContext(tier1OA, tier2Claims, specContext, retrievedSecondary, getStageSourceContextCharBudget("argument_draft")),
                        claim_amendment: assembleBudgetedContext(tier1OA, tier2Claims, specContext, retrievedSecondary, getStageSourceContextCharBudget("claim_amendment")),
                        final_opinion: assembleBudgetedContext(tier1OA, tier2Claims, specContext, retrievedSecondary, getStageSourceContextCharBudget("final_opinion")),
                    };

                    console.log(
                        `[draft_oa_reply] Budgeted context lengths: argument_draft=${downstreamOriginalEvidenceContext.argument_draft.length}, claim_amendment=${downstreamOriginalEvidenceContext.claim_amendment.length}, final_opinion=${downstreamOriginalEvidenceContext.final_opinion.length}`
                    );
                } catch (err: any) {
                    console.warn(`[draft_oa_reply] Situation B RAG failed: ${err?.message || err}. Falling back to old pro-rata clipping.`);
                    downstreamOriginalEvidenceContext = {
                        argument_draft: buildOriginalEvidenceContext(rawDocumentContext, getStageSourceContextCharBudget("argument_draft")),
                        claim_amendment: buildOriginalEvidenceContext(rawDocumentContext, getStageSourceContextCharBudget("claim_amendment")),
                        final_opinion: buildOriginalEvidenceContext(rawDocumentContext, getStageSourceContextCharBudget("final_opinion")),
                    };
                }
            }

            globalVFS.write("oa_stage0_context.json", JSON.stringify({
                checklist: stage0.checklist,
                usedGeminiFileRefs: stage0.usedGeminiFileRefs,
                geminiFileRefCount: stage0.geminiFileRefCount,
                retrievalQueries: stage0.retrievalQueries,
                stage0Status: stage0.status,
                stage0Errors: stage0.errors,
                ragStatus: stage0.ragStatus,
                ragErrors: stage0.ragErrors,
                ragDiagnostics: stage0.ragDiagnostics,
                retrievalContextChars: stage0.retrievalContext.length,
                retrievalContextBudgetChars: getRagContextCharBudget(),
                rawDocumentContextChars: rawDocumentContext.length,
                downstreamHistoryContextChars: downstreamHistoryContext.length,
                downstreamOriginalEvidenceContextChars: {
                    argument_draft: downstreamOriginalEvidenceContext.argument_draft.length,
                    claim_amendment: downstreamOriginalEvidenceContext.claim_amendment.length,
                    final_opinion: downstreamOriginalEvidenceContext.final_opinion.length,
                },
            }, null, 2));

            const payloadBase = {
                ...stage0Input,
                conversationContext: downstreamHistoryContext,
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

            bus?.emit_canvas_intent("oa_drafting");
            writeOaCanvasArtifacts([
                buildOaProgressArtifact(
                    "oa_opinion",
                    "意见陈述书",
                    "oa_opinion",
                    "",
                    "streaming",
                    "法律推理结构已提取，正在起草意见陈述书..."
                ),
            ]);

            const isIncrementalEdit = Boolean(existingOpinion);

            bus?.emit_status("drafter", "working", "正在起草 OA 争辩理由...");
            bus?.emit_draft_snapshot("");
            bus?.emit_canvas_artifact_chunk({
                artifactId: "oa_opinion",
                title: "意见陈述书",
                kind: "oa_opinion",
                text: "",
                reset: true,
            });
            const argumentText = await runTextStage(
                "argument_draft",
                isIncrementalEdit
                    ? buildOATextIncrementalArgumentPrompt(existingOpinion, existingClaims, strategyInstruction)
                    : combinePromptParts(
                        buildOATextOpinionDraftPrompt(),
                        buildOATextArgumentQualityInstructions(),
                        buildOATextFinalQualityInstructions()
                    ),
                {
                    ...payloadBase,
                    originalEvidenceContext: downstreamOriginalEvidenceContext.argument_draft,
                },
                getTextStageMaxTokens("argument_draft"),
                (text: string) => {
                    bus?.emit_chunk(text);
                    bus?.emit_canvas_artifact_chunk({ artifactId: "oa_opinion", title: "意见陈述书", kind: "oa_opinion", text });
                }
            );
            assertActive();
            const argumentDraft = buildArgumentDraftFromText(argumentText);
            if (!argumentDraft) {
                const reason = "OA argument drafting stage produced no usable text.";
                writeOaDraftFailureArtifact(reason);
                return { error: reason };
            }
            globalVFS.write("oa_argument_draft.md", argumentText);
            globalVFS.write("oa_argument_draft.json", JSON.stringify(argumentDraft, null, 2));
            writeOaCanvasArtifacts([
                buildOaProgressArtifact(
                    "oa_opinion",
                    "意见陈述书",
                    "oa_opinion",
                    argumentText,
                    "streaming",
                    "意见陈述书已生成，正在核查权利要求修改方案..."
                ),
            ]);

            bus?.emit_status("drafter", "working", "正在核查权利要求修改方案...");
            bus?.emit_draft_snapshot("");
            bus?.emit_canvas_artifact_chunk({
                artifactId: "oa_claims",
                title: "权利要求书替换页",
                kind: "oa_claims",
                text: "",
                reset: true,
            });
            const claimAmendmentText = await runTextStage(
                "claim_amendment",
                isIncrementalEdit
                    ? buildOATextIncrementalClaimsPrompt(existingOpinion, existingClaims, strategyInstruction)
                    : buildOATextClaimAmendmentPrompt(),
                {
                    ...payloadBase,
                    originalEvidenceContext: downstreamOriginalEvidenceContext.claim_amendment,
                    argumentDraft,
                },
                getTextStageMaxTokens("claim_amendment"),
                (text: string) => {
                    bus?.emit_chunk(text);
                    bus?.emit_canvas_artifact_chunk({ artifactId: "oa_claims", title: "权利要求书替换页", kind: "oa_claims", text });
                }
            );
            assertActive();
            const amendmentPlan = buildClaimAmendmentFromText(claimAmendmentText);
            globalVFS.write("oa_claim_amendment.md", claimAmendmentText);
            globalVFS.write("oa_claim_amendment_plan.json", JSON.stringify(amendmentPlan, null, 2));
            globalVFS.write("oa_response_matrix.json", JSON.stringify(stage0.report?.responseMatrix || [], null, 2));
            globalVFS.write("oa_case_validation.json", JSON.stringify({
                applicationInfo: stage0.report?.applicationInfo || {},
                currentClaimVersion: stage0.report?.currentClaimVersion || {},
                formalValidation: stage0.report?.formalValidation || {},
                fileCoverage: stage0.report?.fileCoverage || suppliedCoverage || {},
            }, null, 2));
            globalVFS.write("oa_derived_facts.json", JSON.stringify({
                version: 1,
                replyDeadline: stage0.report?.applicationInfo?.replyDeadline || {
                    value: "",
                    kind: "unknown",
                    status: "needs_review",
                },
            }, null, 2));

            let integrationComplete = false;
            const stageArtifacts = buildTextStageArtifacts(
                argumentText,
                amendmentPlan,
                buildQualityMemo(stage0, argumentDraft, amendmentPlan, true)
            );
            if (stageArtifacts.length > 0) {
                bus?.emit_status("drafter", "working", "意见陈述书和权利要求方案已形成，正在做一致性校验...");
                writeOaCanvasArtifacts(buildOaStageArtifacts(
                    stageArtifacts,
                    {
                        oa_opinion: "streaming",
                        oa_claims: "streaming",
                        strategy_memo: "streaming",
                    },
                    {
                        oa_opinion: "意见陈述书初稿已生成，等待质量校验。",
                        oa_claims: "权利要求修改稿已生成，等待一致性校验。",
                        strategy_memo: "正在生成一致性与形式合规自查。",
                    }
                ));
            }

            let finalOpinionText = argumentText;
            let finalArgumentDraft = argumentDraft;
            let finalQualityReview = assessFinalOpinionQuality(finalOpinionText, finalArgumentDraft, amendmentPlan, stage0.report);
            const configuredQualityRetries = Number(process.env.OA_QUALITY_MAX_RETRIES ?? 1);
            const maxQualityRetries = Number.isFinite(configuredQualityRetries)
                ? Math.max(0, Math.min(2, Math.floor(configuredQualityRetries)))
                : 1;
            let qualityRetry = 0;
            bus?.emit_workflow_stage("oa_quality_review", "running", { attempt: 1, maxRetries: maxQualityRetries });
            if (!finalQualityReview.shouldExpand && finalQualityReview.reviewReasons.length > 0) {
                console.warn(
                    `[draft_oa_reply] quality review-only; no regeneration reviewReasons=${finalQualityReview.reviewReasons.join("; ")}`
                );
                bus?.emit_status("drafter", "working", "正文已经生成；缺少原文佐证的形式信息会标记待复核，不再触发整篇重写。");
            }
            while (finalQualityReview.shouldExpand && qualityRetry < maxQualityRetries) {
                assertActive();
                qualityRetry += 1;
                console.warn(
                    `[draft_oa_reply] quality retry=${qualityRetry}/${maxQualityRetries} revisionReasons=${finalQualityReview.revisionReasons.join("; ")} reviewReasons=${finalQualityReview.reviewReasons.join("; ")} metrics=${JSON.stringify(finalQualityReview.metrics)}`
                );
                bus?.emit_workflow_stage("oa_quality_review", "degraded", {
                    attempt: qualityRetry,
                    maxRetries: maxQualityRetries,
                    feedback: finalQualityReview.revisionReasons,
                    reviewFeedback: finalQualityReview.reviewReasons,
                    advisories: finalQualityReview.advisories,
                    metrics: finalQualityReview.metrics,
                });
                bus?.emit_status("drafter", "working", `质量校验发现正文缺陷，正在后台进行第 ${qualityRetry} 次修订；当前正文会保留到修订稿完成。`);
                const qualityInput = {
                    revisionAttempt: qualityRetry,
                    feedback: finalQualityReview.revisionReasons,
                    reviewFeedback: finalQualityReview.reviewReasons,
                    advisories: finalQualityReview.advisories,
                    metricsBefore: finalQualityReview.metrics,
                    currentDraftHash: createContentHash(finalOpinionText),
                    amendmentPlanHash: createContentHash(JSON.stringify(amendmentPlan || {})),
                    evidenceContextHash: createContentHash(downstreamOriginalEvidenceContext.final_opinion),
                    promptVersion: "oa-quality-revision-v2",
                };
                globalVFS.write(`oa_quality_input_${qualityRetry}.json`, JSON.stringify(qualityInput, null, 2));
                const qualityBefore = finalQualityReview;
                const revised = await runTextStage(
                    "final_opinion",
                    buildOAQualityRevisionPrompt(),
                    {
                        ...payloadBase,
                        currentDraft: finalOpinionText,
                        qualityFeedback: {
                            ...finalQualityReview,
                            reasons: finalQualityReview.revisionReasons,
                            reviewReasons: [],
                        },
                        amendmentPlan,
                        originalEvidenceContext: downstreamOriginalEvidenceContext.final_opinion,
                        revisionAttempt: qualityRetry,
                    },
                    getTextStageMaxTokens("final_opinion"),
                );
                assertActive();
                if (revised.trim()) {
                    finalOpinionText = revised;
                    finalArgumentDraft = buildArgumentDraftFromText(revised) || finalArgumentDraft;
                }
                finalQualityReview = assessFinalOpinionQuality(finalOpinionText, finalArgumentDraft, amendmentPlan, stage0.report);
                globalVFS.write(`oa_quality_revision_${qualityRetry}.md`, finalOpinionText);
                globalVFS.write(`oa_quality_review_${qualityRetry}.json`, JSON.stringify({
                    before: qualityBefore,
                    after: finalQualityReview,
                    feedbackPassedToRevision: qualityBefore.revisionReasons,
                    reviewFeedbackNotPassedToRevision: qualityBefore.reviewReasons,
                    draftChanged: qualityInput.currentDraftHash !== createContentHash(finalOpinionText),
                    draftHashBefore: qualityInput.currentDraftHash,
                    draftHashAfter: createContentHash(finalOpinionText),
                }, null, 2));
            }

            integrationComplete = finalQualityReview.reasons.length === 0;
            globalVFS.write("oa_final_opinion.md", finalOpinionText);
            globalVFS.write("oa_final_quality_review.json", JSON.stringify({
                ...finalQualityReview,
                attempts: qualityRetry + 1,
                maxRetries: maxQualityRetries,
                status: integrationComplete ? "success" : "review_required",
            }, null, 2));
            bus?.emit_workflow_stage(
                "oa_quality_review",
                integrationComplete ? "success" : "review_required",
                {
                    attempts: qualityRetry + 1,
                    maxRetries: maxQualityRetries,
                    feedback: finalQualityReview.reasons,
                    advisories: finalQualityReview.advisories,
                    metrics: finalQualityReview.metrics,
                },
            );

            const artifacts = buildTextStageArtifacts(
                finalOpinionText,
                amendmentPlan,
                buildQualityMemo(stage0, finalArgumentDraft, amendmentPlan, integrationComplete)
            );
            if (artifacts.length === 0) {
                const reason = "OA drafting pipeline produced no canvas artifacts.";
                writeOaDraftFailureArtifact(reason);
                return { error: reason };
            }

            const finalArtifacts = integrationComplete
                ? artifacts
                : buildOaStageArtifacts(
                    artifacts,
                    { oa_opinion: "review_required", oa_claims: "review_required", strategy_memo: "review_required" },
                    {
                        oa_opinion: finalQualityReview.revisionReasons.length > 0
                            ? "正文自动修订后仍有内容校验项，待律师复核。"
                            : "正文已经生成；部分形式信息或原始证据待律师核对。",
                        oa_claims: "请律师核对修改范围、替换页与说明书依据。",
                        strategy_memo: finalQualityReview.revisionReasons.length > 0
                            ? "仍有正文内容校验项，请按自查反馈复核。"
                            : "正文校验已结束；请复核尚未确认的形式信息或原始证据。",
                    },
                );
            const mapped = writeOaCanvasArtifacts(finalArtifacts);
            const hasDegradedDependency = fileReadStatus === "degraded" || stage0.status === "degraded" || stage0.ragStatus !== "success";
            const taskOutcome = integrationComplete
                ? hasDegradedDependency ? "review_required" : "success"
                : "review_required";
            bus?.emit_task_outcome(taskOutcome, {
                qualityAttempts: qualityRetry + 1,
                qualityFeedback: finalQualityReview.reasons,
                revisionReasons: finalQualityReview.revisionReasons,
                reviewReasons: finalQualityReview.reviewReasons,
                stage0Status: stage0.status,
                ragStatus: stage0.ragStatus,
                fileReadStatus,
            });

            return {
                status: integrationComplete && !hasDegradedDependency ? "drafted" : "review_required",
                taskOutcome,
                intent: "oa_drafting",
                artifactCount: artifacts.length,
                titles: artifacts.map((artifact) => artifact.title),
                mappedOaDocs: {
                    opinion: Boolean(mapped.opinionResponse),
                    claims: Boolean(mapped.claimsAmendment),
                },
                stages: {
                    opinion: true,
                    amendment: true,
                    validation: integrationComplete,
                },
            };
        } catch (err: any) {
            const reason = `OA drafting pipeline failed: ${err?.message || err}`;
            bus?.emit_workflow_stage("oa_pipeline", "failed", {
                code: String(err?.code || "OA_DRAFT_PIPELINE_FAILED"),
                message: reason,
            });
            writeOaDraftFailureArtifact(reason);
            return { error: reason };
        }
    },
};

export { globalVFS };
