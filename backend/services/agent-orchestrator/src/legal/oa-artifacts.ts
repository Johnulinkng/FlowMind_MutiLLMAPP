export interface CanvasArtifact {
    id: string;
    title: string;
    summary?: string;
    kind: string;
    content: string;
    status?: "pending" | "streaming" | "complete" | "review_required";
    progressLabel?: string;
}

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

function hasToken(value: string, tokens: string[]): boolean {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return false;
    return tokens.some((token) => normalized.includes(token));
}

function isOpinionByKind(kind: string): boolean {
    return hasToken(kind, OA_OPINION_KIND_TOKENS);
}

function isClaimsByKind(kind: string): boolean {
    return hasToken(kind, OA_CLAIMS_KIND_TOKENS);
}

function isOpinionByTitle(title: string): boolean {
    return hasToken(title, OA_OPINION_TITLE_TOKENS);
}

function isClaimsByTitle(title: string): boolean {
    return hasToken(title, OA_CLAIMS_TITLE_TOKENS);
}

export function normalizeCanvasArtifacts(rawArtifacts: any[]): CanvasArtifact[] {
    return rawArtifacts
        .map((artifact: any, index: number) => ({
            id: String(artifact?.id || `artifact_${index + 1}`),
            title: String(artifact?.title || `文档 ${index + 1}`).trim(),
            summary: typeof artifact?.summary === "string" ? artifact.summary.trim() : undefined,
            kind: String(artifact?.kind || "document").trim(),
            content: String(artifact?.content || "").trim(),
            status: normalizeArtifactStatus(artifact?.status),
            progressLabel: typeof artifact?.progressLabel === "string" ? artifact.progressLabel.trim() : undefined,
        }))
        .filter((artifact: CanvasArtifact) => artifact.title && artifact.content);
}

function normalizeArtifactStatus(value: unknown): CanvasArtifact["status"] | undefined {
    return value === "pending" || value === "streaming" || value === "complete" || value === "review_required" ? value : undefined;
}

export function isOaIntent(intent: string | null | undefined): boolean {
    const normalized = String(intent || "").trim().toLowerCase();
    if (normalized === "oa_drafting" || normalized === "oa") return true;
    if (normalized.includes("office action") || normalized.includes("审查意见")) return true;
    return /(^|[\s:_-])oa([\s:_-]|$)/.test(normalized);
}

export function mapOaArtifactsToDualDocs(artifacts: CanvasArtifact[]): { opinionResponse: string; claimsAmendment: string } {
    let opinionResponse = "";
    let claimsAmendment = "";
    const usedIndexes = new Set<number>();

    for (let i = 0; i < artifacts.length; i++) {
        const artifact = artifacts[i]!;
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
        if (usedIndexes.has(i)) continue;
        const artifact = artifacts[i]!;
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
