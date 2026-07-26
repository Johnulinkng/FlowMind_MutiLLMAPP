import { env } from "../../common/env";
import * as arkFile from "./ark-file";
import * as geminiFile from "./gemini-file";
import type { TranslationLayoutPage } from "@flowmind/contracts";

export type DocumentOcrProvider = "gemini" | "ark";

export type DocumentOcrCancellationCheck = () => Promise<boolean>;
export type DocumentBatchOcrInput = { id: string; localPath: string; filename: string };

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

export async function extractTextWithDocumentOcrBatch(
    inputs: DocumentBatchOcrInput[],
    prompt: string,
    options?: { cancellationCheck?: DocumentOcrCancellationCheck },
): Promise<Record<string, string>> {
    if (getDocumentOcrProvider() === "gemini") {
        return geminiFile.extractTextWithGeminiBatch(inputs, prompt, options);
    }
    const entries = await Promise.all(inputs.map(async input => [
        input.id,
        await arkFile.extractTextWithArk(input.localPath, input.filename, prompt, options),
    ] as const));
    return Object.fromEntries(entries);
}

export async function extractLayoutWithDocumentOcrBatch(
    inputs: DocumentBatchOcrInput[],
    prompt: string,
    options?: { cancellationCheck?: DocumentOcrCancellationCheck },
): Promise<Record<string, TranslationLayoutPage> | null> {
    if (getDocumentOcrProvider() !== "gemini") return null;
    return geminiFile.extractLayoutWithGeminiBatch(inputs, prompt, options);
}
