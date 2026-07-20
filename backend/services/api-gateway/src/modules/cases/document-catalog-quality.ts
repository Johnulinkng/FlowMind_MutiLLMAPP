export type DocumentCatalogQualityInput = {
    catalogStatus?: string;
    catalogUpdatedAt?: string;
    uploadedAt?: string;
    parseStatus?: string;
    extractedMeta?: {
        sourceScope?: "catalog" | "full";
        summary?: string;
        keyContent?: string[];
        confidence?: number;
        needsReview?: boolean;
    };
};

export function documentCatalogQuality(document: DocumentCatalogQualityInput): number {
    const meta = document.extractedMeta;
    let score = 0;
    if (meta?.sourceScope === "full") score += 1_000;
    if (document.catalogStatus === "completed") score += 200;
    if (document.parseStatus === "completed") score += 40;
    if (meta) score += meta.needsReview ? -80 : 80;
    if (meta?.summary?.trim()) score += 20;
    score += Math.min(20, meta?.keyContent?.length ?? 0);
    if (typeof meta?.confidence === "number" && Number.isFinite(meta.confidence)) {
        score += Math.round(Math.max(0, Math.min(1, meta.confidence)) * 10);
    }
    return score;
}

export function preferWorkspaceDocument(
    candidate: DocumentCatalogQualityInput,
    current: DocumentCatalogQualityInput,
): boolean {
    const scoreDelta = documentCatalogQuality(candidate) - documentCatalogQuality(current);
    if (scoreDelta !== 0) return scoreDelta > 0;
    const candidateTime = Date.parse(candidate.catalogUpdatedAt || candidate.uploadedAt || "") || 0;
    const currentTime = Date.parse(current.catalogUpdatedAt || current.uploadedAt || "") || 0;
    return candidateTime > currentTime;
}
