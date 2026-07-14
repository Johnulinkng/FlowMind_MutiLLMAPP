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

async function fetchDocumentText(docId: string): Promise<{ ready: boolean; text: string }> {
    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const response = await fetch(
        `${apiGatewayUrl}/api/v1/internal/documents/${encodeURIComponent(docId)}/text?parseMode=default&wait=true`,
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
        const docContext: string = args.__documentContext || "";
        const availableDocuments: AvailableDocument[] = Array.isArray(args.__availableDocuments)
            ? args.__availableDocuments
                .map((document: any) => ({
                    docId: String(document?.docId || "").trim(),
                    filename: String(document?.filename || document?.docId || "").trim(),
                }))
                .filter((document: AvailableDocument) => document.docId)
            : [];

        // Split by blocks using lookahead for the custom headers
        const blocks = docContext.split(/(?=\[附件文档:\s*[^\]]+\])/);
        const matchedBlocks: string[] = [];

        for (const block of blocks) {
            if (docId && !block.toLowerCase().includes(docId.toLowerCase())) {
                continue;
            }
            if (query) {
                matchedBlocks.push(...findExcerpts(block, query, "inline document"));
            } else {
                // Return first 4000 characters of the matched block
                matchedBlocks.push(block.substring(0, 4000));
            }
        }

        if (matchedBlocks.length > 0) {
            return { matchedSections: matchedBlocks.slice(0, 4), source: "inline_context" };
        }

        const selectedDocuments = availableDocuments
            .filter((document) => !docId || document.docId === docId || document.filename.toLowerCase().includes(docId.toLowerCase()))
            .slice(0, docId ? 1 : 3);
        if (selectedDocuments.length === 0) {
            return { message: "No matching document is available in the current case workspace." };
        }

        const pendingDocuments: string[] = [];
        for (const document of selectedDocuments) {
            try {
                const payload = await fetchDocumentText(document.docId);
                if (!payload.ready) {
                    pendingDocuments.push(document.filename);
                    continue;
                }
                matchedBlocks.push(...findExcerpts(payload.text, query, document.filename));
                if (matchedBlocks.length >= 4) break;
            } catch (error: any) {
                console.warn(`[read_document_section] ${document.docId}: ${error?.message || error}`);
            }
        }

        if (matchedBlocks.length > 0) {
            return { matchedSections: matchedBlocks.slice(0, 4), source: "document_workspace" };
        }
        if (pendingDocuments.length > 0) {
            return { message: `Document parsing is still in progress: ${pendingDocuments.join(", ")}` };
        }
        return { message: "No matching sections found for the specified query or document." };
    }
};
