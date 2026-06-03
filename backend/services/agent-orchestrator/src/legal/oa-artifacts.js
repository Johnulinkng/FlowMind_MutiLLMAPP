"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeCanvasArtifacts = normalizeCanvasArtifacts;
exports.isOaIntent = isOaIntent;
exports.mapOaArtifactsToDualDocs = mapOaArtifactsToDualDocs;
const OA_OPINION_KIND_TOKENS = [
    "oa_opinion",
    "opinion_response",
    "opinion",
    "response",
    "argument",
    "statement",
];
const OA_CLAIMS_KIND_TOKENS = [
    "oa_claims",
    "claims_amendment",
    "claim_amendment",
    "amended_claims",
    "claims",
    "amendment",
];
const OA_OPINION_TITLE_TOKENS = [
    "意见陈述",
    "意见书",
    "陈述书",
    "答复意见",
    "审查意见答复",
    "response",
    "opinion",
];
const OA_CLAIMS_TITLE_TOKENS = [
    "权利要求修改",
    "权利要求书修改",
    "修改稿",
    "修正稿",
    "claim amendment",
    "claims amendment",
    "amended claims",
];
function hasToken(value, tokens) {
    const normalized = value.trim().toLowerCase();
    if (!normalized)
        return false;
    return tokens.some((token) => normalized.includes(token));
}
function isOpinionByKind(kind) {
    return hasToken(kind, OA_OPINION_KIND_TOKENS);
}
function isClaimsByKind(kind) {
    return hasToken(kind, OA_CLAIMS_KIND_TOKENS);
}
function isOpinionByTitle(title) {
    return hasToken(title, OA_OPINION_TITLE_TOKENS);
}
function isClaimsByTitle(title) {
    return hasToken(title, OA_CLAIMS_TITLE_TOKENS);
}
function normalizeCanvasArtifacts(rawArtifacts) {
    return rawArtifacts
        .map((artifact, index) => ({
        id: String(artifact?.id || `artifact_${index + 1}`),
        title: String(artifact?.title || `文档 ${index + 1}`).trim(),
        kind: String(artifact?.kind || "document").trim(),
        content: String(artifact?.content || "").trim(),
        status: normalizeArtifactStatus(artifact?.status),
        progressLabel: typeof artifact?.progressLabel === "string" ? artifact.progressLabel.trim() : undefined,
    }))
        .filter((artifact) => artifact.title && artifact.content);
}
function normalizeArtifactStatus(value) {
    return value === "pending" || value === "streaming" || value === "complete" ? value : undefined;
}
function isOaIntent(intent) {
    const normalized = String(intent || "").trim().toLowerCase();
    if (normalized === "oa_drafting" || normalized === "oa")
        return true;
    if (normalized.includes("office action") || normalized.includes("审查意见"))
        return true;
    return /(^|[\s:_-])oa([\s:_-]|$)/.test(normalized);
}
function mapOaArtifactsToDualDocs(artifacts) {
    let opinionResponse = "";
    let claimsAmendment = "";
    const usedIndexes = new Set();
    for (let i = 0; i < artifacts.length; i++) {
        const artifact = artifacts[i];
        if (!opinionResponse && isOpinionByKind(artifact.kind)) {
            opinionResponse = artifact.content;
            usedIndexes.add(i);
            continue;
        }
        if (!claimsAmendment && isClaimsByKind(artifact.kind)) {
            claimsAmendment = artifact.content;
            usedIndexes.add(i);
        }
    }
    for (let i = 0; i < artifacts.length; i++) {
        if (usedIndexes.has(i))
            continue;
        const artifact = artifacts[i];
        if (!opinionResponse && isOpinionByTitle(artifact.title)) {
            opinionResponse = artifact.content;
            usedIndexes.add(i);
            continue;
        }
        if (!claimsAmendment && isClaimsByTitle(artifact.title)) {
            claimsAmendment = artifact.content;
            usedIndexes.add(i);
        }
    }
    return { opinionResponse, claimsAmendment };
}
