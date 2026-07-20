type ReportSegment = {
    id?: string;
    order?: number;
    type?: string;
    source?: string;
};

type ReportDraftSegment = {
    target?: string;
    status?: string;
};

export type TranslationReportInput = {
    id: string;
    title: string;
    text: string;
    draft: string;
    segmentsJson: string;
    draftSegmentsJson: string;
};

export type TranslationCompletionReport = {
    version: 1;
    workflow: "translation";
    status: "success" | "degraded" | "review_required";
    targetLanguage: string;
    documentCount: number;
    summary?: string;
    documents: Array<{
        id: string;
        title: string;
        sourceChars: number;
        draftChars: number;
        segmentCount: number;
        translatedCount: number;
        headings: string[];
        representativeSegments: Array<{
            id: string;
            type: string;
            sourcePreview: string;
            targetPreview: string;
        }>;
    }>;
};

function compactPreview(value: unknown, maxChars = 280): string {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

function parseSegments(value: string): ReportSegment[] {
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === "object") : [];
    } catch {
        return [];
    }
}

function parseDraftSegments(value: string): Record<string, ReportDraftSegment> {
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function representativeIndexes(segments: ReportSegment[]): number[] {
    if (segments.length === 0) return [];
    const headingIndexes = segments
        .map((segment, index) => segment.type === "heading" ? index : -1)
        .filter(index => index >= 0)
        .slice(0, 3);
    const candidates = [0, ...headingIndexes, Math.floor(segments.length / 2), segments.length - 1];
    return [...new Set(candidates)].slice(0, 6);
}

export function buildTranslationCompletionReport(
    documents: TranslationReportInput[],
    targetLanguage: string,
    status: TranslationCompletionReport["status"],
): TranslationCompletionReport {
    return {
        version: 1,
        workflow: "translation",
        status,
        targetLanguage,
        documentCount: documents.length,
        documents: documents.map(document => {
            const segments = parseSegments(document.segmentsJson);
            const draftSegments = parseDraftSegments(document.draftSegmentsJson);
            const headings = segments
                .filter(segment => segment.type === "heading")
                .map(segment => compactPreview(segment.source, 120))
                .filter(Boolean)
                .slice(0, 8);
            const representativeSegments = representativeIndexes(segments).map(index => {
                const segment = segments[index] || {};
                const id = String(segment.id || `segment_${index + 1}`);
                return {
                    id,
                    type: String(segment.type || "paragraph"),
                    sourcePreview: compactPreview(segment.source),
                    targetPreview: compactPreview(draftSegments[id]?.target),
                };
            }).filter(segment => segment.sourcePreview || segment.targetPreview);
            const translatedCount = Object.values(draftSegments)
                .filter(segment => segment && typeof segment === "object" && segment.status === "translated" && compactPreview(segment.target)).length;

            return {
                id: document.id,
                title: document.title,
                sourceChars: document.text.length,
                draftChars: document.draft.length,
                segmentCount: segments.length,
                translatedCount,
                headings,
                representativeSegments,
            };
        }),
    };
}
