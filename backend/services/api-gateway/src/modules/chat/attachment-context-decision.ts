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

    return {
        // Keep default/exact aligned: non-doc attachments always inject extracted text
        // while retaining Gemini refs when upload succeeds.
        shouldInjectText: true,
        shouldKeepGeminiFileRef: input.uploadState === "succeeded"
    };
}
