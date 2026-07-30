import type { Tool } from "./index";

type AvailableDocument = {
    docId: string;
    filename: string;
};

function findExcerpts(text: string, query: string, label: string): string[] {
    if (!text.trim()) return [];
    if (!query) return [`[${label}]\n${text.slice(0, 4_000)}`];

    const excerpts: string[] = [];
    const haystack = text.toLowerCase();
    const needle = query.toLowerCase();
    let cursor = 0;
    while (excerpts.length < 4) {
        const index = haystack.indexOf(needle, cursor);
        if (index < 0) break;
        const start = Math.max(0, index - 1_000);
        const end = Math.min(text.length, index + needle.length + 3_000);
        excerpts.push(`[${label} · matching "${query}"]\n...${text.slice(start, end)}...`);
        cursor = Math.max(index + needle.length, end);
    }
    return excerpts;
}

async function fetchDocumentText(docId: string, parseMode: string): Promise<{ ready: boolean; text: string }> {
    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const response = await fetch(
        `${apiGatewayUrl}/api/v1/internal/documents/${encodeURIComponent(docId)}/text?parseMode=${encodeURIComponent(parseMode)}&wait=true`,
    );
    if (response.status === 202) return { ready: false, text: "" };
    if (!response.ok) throw new Error(`Document read failed with status ${response.status}`);
    const payload = await response.json() as any;
    return { ready: payload?.ready !== false, text: typeof payload?.text === "string" ? payload.text : "" };
}

export const read_document_section: Tool = {
    name: "read_document_section",
    description: "Reads or searches one file from the case document catalog. Use it only when the lightweight category and summary are not enough for the current task.",
    execute: async (args) => {
        const query: string = String(args.query || args.keyword || "").trim();
        const docId: string = String(args.docId || "").trim();
        const pageNumber = Number.isFinite(Number(args.pageNumber)) ? Number(args.pageNumber) : null;
        const sectionId = String(args.sectionId || "").trim();
        // The business router is authoritative. Page/section lookup must not promote
        // an OA or general request into translation-only structural OCR.
        const parseMode = args.__parseMode === "exact" ? "exact" : "default";
        const docContext: string = args.__documentContext || "";
        const documentIndex = Array.isArray(args.__oaDocumentIndex) ? args.__oaDocumentIndex : [];
        const availableDocuments: AvailableDocument[] = Array.isArray(args.__availableDocuments)
            ? args.__availableDocuments
                .map((document: any) => ({
                    docId: String(document?.docId || "").trim(),
                    filename: String(document?.filename || document?.docId || "").trim(),
                }))
                .filter((document: AvailableDocument) => document.docId)
            : [];

        if (!query && !docId && pageNumber == null && !sectionId) {
            return { error: "Specify a document, page, section, or query before reading document evidence.", status: "failed" };
        }

        // Split by blocks using lookahead for the custom headers
        const blocks = docContext.split(/(?=\[附件文档:\s*[^\]]+\])/);
        const matchedBlocks: string[] = [];

        if (pageNumber == null && !sectionId) {
            for (const block of blocks) {
                if (docId && !block.toLowerCase().includes(docId.toLowerCase())) {
                    continue;
                }
                if (query) {
                    matchedBlocks.push(...findExcerpts(block, query, "inline document"));
                } else {
                    matchedBlocks.push(block.substring(0, 4000));
                }
            }
        }

        if (matchedBlocks.length > 0) {
            return { status: "success", matchedSections: matchedBlocks.slice(0, 4), source: "inline_context" };
        }

        const selectedDocuments = availableDocuments
            .filter((document) => !docId || document.docId === docId || document.filename.toLowerCase().includes(docId.toLowerCase()))
            .slice(0, docId ? 1 : 3);
        if (selectedDocuments.length === 0) {
            return { error: "No matching document is available in the current case workspace.", status: "failed" };
        }

        const pendingDocuments: string[] = [];
        const missingIndexedRanges: string[] = [];
        for (const document of selectedDocuments) {
            try {
                const payload = await fetchDocumentText(document.docId, parseMode);
                if (!payload.ready) {
                    pendingDocuments.push(document.filename);
                    continue;
                }
                const indexEntry = documentIndex.find((entry: any) => String(entry?.docId || "") === document.docId);
                const indexedRange = sectionId
                    ? indexEntry?.sections?.find((section: any) => String(section?.id || "") === sectionId)
                    : pageNumber != null
                        ? indexEntry?.pages?.find((page: any) => Number(page?.pageNumber) === pageNumber)
                        : null;
                if (indexedRange && Number.isFinite(indexedRange.start) && Number.isFinite(indexedRange.end)) {
                    const start = Math.max(0, Number(indexedRange.start));
                    const end = Math.min(payload.text.length, Number(indexedRange.end));
                    matchedBlocks.push(`[${document.filename} · ${sectionId || `page ${pageNumber}`}]\n${payload.text.slice(start, end)}`);
                } else if (pageNumber != null || sectionId) {
                    missingIndexedRanges.push(`${document.filename}: ${sectionId || `page ${pageNumber}`}`);
                } else {
                    matchedBlocks.push(...findExcerpts(payload.text, query, document.filename));
                }
                if (matchedBlocks.length >= 4) break;
            } catch (error: any) {
                console.warn(`[read_document_section] ${document.docId}: ${error?.message || error}`);
            }
        }

        if (matchedBlocks.length > 0) {
            return { status: "success", matchedSections: matchedBlocks.slice(0, 4), source: "document_workspace", parseMode };
        }
        if (pendingDocuments.length > 0) {
            return { error: `Document parsing is still in progress: ${pendingDocuments.join(", ")}`, status: "failed", retryable: true };
        }
        if (missingIndexedRanges.length > 0) {
            return { error: `The requested indexed range was not found: ${missingIndexedRanges.join(", ")}`, status: "degraded", parseMode };
        }
        return { status: "degraded", message: "No matching sections found for the specified query or document." };
    }
};
