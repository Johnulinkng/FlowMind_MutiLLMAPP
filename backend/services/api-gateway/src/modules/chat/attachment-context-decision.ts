import type { ParseMode } from "../cases/parse-mode";

export type GeminiUploadState = "succeeded" | "failed" | "skipped";

export interface AttachmentContextDecisionInput {
    parseMode: ParseMode;
    extension: string;
    uploadState: GeminiUploadState;
}

export interface AttachmentContextDecision {
    shouldInjectText: boolean;
    shouldKeepGeminiFileRef: boolean;
}

function normalizeExtension(extension: string): string {
    return extension.trim().toLowerCase();
}

export function isWordDocumentExtension(extension: string): boolean {
    const normalized = normalizeExtension(extension);
    return normalized === ".doc" || normalized === ".docx";
}

export function decideAttachmentContextDecision(
    input: AttachmentContextDecisionInput
): AttachmentContextDecision {
    if (isWordDocumentExtension(input.extension)) {
        return { shouldInjectText: true, shouldKeepGeminiFileRef: false };
    }

    if (input.parseMode === "default") {
        return {
            shouldInjectText: true,
            shouldKeepGeminiFileRef: input.uploadState === "succeeded"
        };
    }

    if (input.uploadState === "failed") {
        return { shouldInjectText: true, shouldKeepGeminiFileRef: false };
    }

    return {
        shouldInjectText: false,
        shouldKeepGeminiFileRef: input.uploadState === "succeeded"
    };
}
