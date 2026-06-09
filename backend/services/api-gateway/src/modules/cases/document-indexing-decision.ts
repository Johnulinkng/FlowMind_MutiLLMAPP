import type { ParseStatus } from "./parse-mode";

export type UploadIntent = "vectorize" | "agent_read";
export type RagStatus = "indexed" | "pending" | "not_indexed";

export function shouldQueueEmbeddingForUpload(input: {
    intent: UploadIntent;
    hasCachedDefaultText: boolean;
    latestStatus: ParseStatus;
    ragStatus?: RagStatus | null;
}): boolean {
    if (input.intent !== "vectorize") return false;
    if (input.latestStatus === "processing") return false;
    return !input.hasCachedDefaultText || input.ragStatus !== "indexed";
}
