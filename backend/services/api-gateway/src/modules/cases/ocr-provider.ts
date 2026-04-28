import { env } from "../../common/env";
import * as arkFile from "./ark-file";
import * as geminiFile from "./gemini-file";

export type DocumentOcrProvider = "gemini" | "ark";

export type DocumentOcrCancellationCheck = () => Promise<boolean>;

export function resolveDocumentOcrProvider(rawValue?: string | null): DocumentOcrProvider {
    const normalized = (rawValue || "").trim().toLowerCase();
    if (normalized === "ark") return "ark";
    if (normalized === "gemini" || normalized === "") return "gemini";

    console.warn(`[DocumentOCR] Unsupported DOCUMENT_OCR_PROVIDER='${rawValue}', fallback to gemini`);
    return "gemini";
}

export function getDocumentOcrProvider(): DocumentOcrProvider {
    return resolveDocumentOcrProvider(process.env.DOCUMENT_OCR_PROVIDER || env.DOCUMENT_OCR_PROVIDER);
}

export async function extractTextWithDocumentOcr(
    localPath: string,
    filename: string,
    prompt?: string,
    options?: { cancellationCheck?: DocumentOcrCancellationCheck }
): Promise<string> {
    const provider = getDocumentOcrProvider();

    if (provider === "ark") {
        return arkFile.extractTextWithArk(localPath, filename, prompt, {
            cancellationCheck: options?.cancellationCheck,
        });
    }

    return geminiFile.extractTextWithGemini(localPath, filename, prompt, {
        cancellationCheck: options?.cancellationCheck,
    });
}
