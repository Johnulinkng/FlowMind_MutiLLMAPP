import type { Tool } from "./index";

export const read_document_section: Tool = {
    name: "read_document_section",
    description: "Reads a specific section or searches for keywords/queries within the attached documents to retrieve original context chunks.",
    execute: async (args) => {
        const query: string = String(args.query || args.keyword || "").trim();
        const docId: string = String(args.docId || "").trim();
        const docContext: string = args.__documentContext || "";

        if (!docContext) {
            return { error: "No document context available to search." };
        }

        // Split by blocks using lookahead for the custom headers
        const blocks = docContext.split(/(?=\[附件文档:\s*[^\]]+\])/);
        const matchedBlocks: string[] = [];

        for (const block of blocks) {
            if (docId && !block.toLowerCase().includes(docId.toLowerCase())) {
                continue;
            }
            if (query) {
                // Find occurrences of query/keyword
                const idx = block.toLowerCase().indexOf(query.toLowerCase());
                if (idx !== -1) {
                    // Extract a window of text around the match
                    const start = Math.max(0, idx - 1000);
                    const end = Math.min(block.length, idx + 3000);
                    matchedBlocks.push(`[Excerpt matching "${query}"]:\n...${block.substring(start, end)}...`);
                }
            } else {
                // Return first 4000 characters of the matched block
                matchedBlocks.push(block.substring(0, 4000));
            }
        }

        if (matchedBlocks.length === 0) {
            return { message: "No matching sections found for the specified query/docId." };
        }

        return { matchedSections: matchedBlocks };
    }
};
