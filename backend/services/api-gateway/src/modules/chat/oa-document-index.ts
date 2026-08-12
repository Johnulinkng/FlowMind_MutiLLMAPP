import * as crypto from "node:crypto";

export type OaIndexedSource = {
    docId: string;
    filename: string;
    text: string;
    parseMode: "default" | "exact";
};

export type OaDocumentReadFailure = {
    docId: string;
    filename: string;
    code: string;
    message: string;
};

export type OaDocumentIndexEntry = {
    docId: string;
    filename: string;
    parseMode: "default" | "exact";
    contentHash: string;
    charCount: number;
    pages: Array<{ pageNumber: number | null; start: number; end: number; charCount: number; ocrFailed: boolean }>;
    sections: Array<{ id: string; title: string; pageNumber: number | null; start: number; end: number }>;
};

export type OaCoverageManifest = {
    status: "success" | "degraded" | "failed";
    expectedDocumentCount: number;
    readableDocumentCount: number;
    failedDocumentCount: number;
    failureCount: number;
    totalPageCount: number;
    failedPageCount: number;
    allAttachmentsCovered: boolean;
    expectedDocIds: string[];
    readableDocIds: string[];
    failures: OaDocumentReadFailure[];
};

export function shouldBlockOaGeneration(coverage: OaCoverageManifest | null | undefined): boolean {
    return Boolean(
        coverage
        && (coverage.status === "failed" || coverage.readableDocumentCount === 0),
    );
}

const PAGE_MARKER = /<§§FM_PAGE:(\d+)§§>/g;
const HEADING_LINE = /^(?:#{1,6}\s+|第[一二三四五六七八九十百千0-9]+[章节部分项]|[一二三四五六七八九十]+[、.．]|\d+(?:\.\d+){0,4}[、.．\s])[\s\S]{1,160}$/;

function buildPages(text: string) {
    const markers = Array.from(text.matchAll(PAGE_MARKER));
    if (markers.length === 0) {
        return [{
            pageNumber: null,
            start: 0,
            end: text.length,
            charCount: text.length,
            ocrFailed: text.includes("[PAGE_OCR_FAILED]"),
        }];
    }

    return markers.map((marker, index) => {
        const start = (marker.index || 0) + marker[0].length;
        const end = index + 1 < markers.length ? (markers[index + 1]?.index || text.length) : text.length;
        const pageText = text.slice(start, end);
        const parsed = Number.parseInt(marker[1] || "", 10);
        return {
            pageNumber: Number.isFinite(parsed) ? parsed : null,
            start,
            end,
            charCount: Math.max(0, end - start),
            ocrFailed: pageText.includes("[PAGE_OCR_FAILED]"),
        };
    });
}

function pageAtOffset(pages: ReturnType<typeof buildPages>, offset: number) {
    return pages.find(page => offset >= page.start && offset <= page.end)?.pageNumber ?? null;
}

function buildSections(text: string, pages: ReturnType<typeof buildPages>) {
    const headings: Array<{ title: string; start: number }> = [];
    let offset = 0;
    for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
        const title = line.trim();
        if (title && title.length <= 180 && HEADING_LINE.test(title)) headings.push({ title, start: offset });
        offset += line.length + 1;
    }

    if (headings.length === 0) {
        return pages.map((page, index) => ({
            id: `page_${page.pageNumber ?? index + 1}`,
            title: page.pageNumber == null ? `Document block ${index + 1}` : `Page ${page.pageNumber}`,
            pageNumber: page.pageNumber,
            start: page.start,
            end: page.end,
        }));
    }

    return headings.map((heading, index) => ({
        id: `section_${index + 1}`,
        title: heading.title,
        pageNumber: pageAtOffset(pages, heading.start),
        start: heading.start,
        end: index + 1 < headings.length ? headings[index + 1]!.start : text.length,
    }));
}

export function buildOaEvidenceIndex(
    expectedDocIds: string[],
    sources: OaIndexedSource[],
    failures: OaDocumentReadFailure[],
): { documentIndex: OaDocumentIndexEntry[]; coverage: OaCoverageManifest } {
    const expected = Array.from(new Set(expectedDocIds.filter(Boolean)));
    const byDocId = new Map<string, OaIndexedSource>();
    for (const source of sources) {
        if (!source.docId || !source.text.trim()) continue;
        byDocId.set(source.docId, source);
    }
    const documentIndex = Array.from(byDocId.values()).map(source => {
        const pages = buildPages(source.text);
        return {
            docId: source.docId,
            filename: source.filename,
            parseMode: source.parseMode,
            contentHash: crypto.createHash("sha256").update(source.text).digest("hex"),
            charCount: source.text.length,
            pages,
            sections: buildSections(source.text, pages),
        };
    });
    const readableDocIds = documentIndex.map(document => document.docId);
    const unresolved = expected.filter(docId => !byDocId.has(docId));
    const normalizedFailures = [...failures];
    const failedPages = documentIndex.flatMap(document => document.pages
        .filter(page => page.ocrFailed)
        .map(page => ({
            docId: document.docId,
            filename: document.filename,
            pageNumber: page.pageNumber,
        })));
    for (const page of failedPages) {
        normalizedFailures.push({
            docId: page.docId,
            filename: page.filename,
            code: "PAGE_OCR_FAILED",
            message: `OCR failed for page ${page.pageNumber ?? "unknown"}; OA evidence coverage is incomplete.`,
        });
    }
    for (const docId of unresolved) {
        if (normalizedFailures.some(failure => failure.docId === docId)) continue;
        normalizedFailures.push({
            docId,
            filename: docId,
            code: "DOCUMENT_NOT_READ",
            message: "No readable exact text was produced for this attachment.",
        });
    }
    const allAttachmentsCovered = expected.length > 0 && unresolved.length === 0;
    const status: OaCoverageManifest["status"] = documentIndex.length === 0
        ? "failed"
        : allAttachmentsCovered && normalizedFailures.length === 0
            ? "success"
            : "degraded";
    return {
        documentIndex,
        coverage: {
            status,
            expectedDocumentCount: expected.length,
            readableDocumentCount: documentIndex.length,
            failedDocumentCount: new Set(normalizedFailures.map(failure => failure.docId)).size,
            failureCount: normalizedFailures.length,
            totalPageCount: documentIndex.reduce((sum, document) => sum + document.pages.length, 0),
            failedPageCount: failedPages.length,
            allAttachmentsCovered,
            expectedDocIds: expected,
            readableDocIds,
            failures: normalizedFailures,
        },
    };
}
