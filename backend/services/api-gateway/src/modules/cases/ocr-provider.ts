import { env } from "../../common/env";
import * as arkFile from "./ark-file";
import * as geminiFile from "./gemini-file";
import type { TranslationLayoutPage } from "@flowmind/contracts";
import { AsyncConcurrencyLimiter } from "../../common/async-concurrency-limiter";

export type DocumentOcrProvider = "gemini" | "ark";

export type DocumentOcrCancellationCheck = () => Promise<boolean>;
export type DocumentBatchOcrInput = { id: string; localPath: string; filename: string };

const DOCUMENT_OCR_GLOBAL_CONCURRENCY = Math.max(
    1,
    Number(process.env.DOCUMENT_OCR_GLOBAL_CONCURRENCY || 6),
);
const documentOcrLimiter = new AsyncConcurrencyLimiter(DOCUMENT_OCR_GLOBAL_CONCURRENCY);

async function runGeminiOcr<T>(
    label: string,
    work: () => Promise<T>,
    cancellationCheck?: DocumentOcrCancellationCheck,
): Promise<T> {
    return documentOcrLimiter.run(async () => {
        if (await cancellationCheck?.()) {
            throw new arkFile.DocumentProcessingCancelledError();
        }
        return work();
    }, (waitMs, snapshot) => {
        if (waitMs < 1_000) return;
        console.log(
            `[DocumentOCR] provider_slot_acquired label=${label} waitMs=${waitMs} `
            + `active=${snapshot.active}/${snapshot.limit} queued=${snapshot.queued}`,
        );
    });
}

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

    return runGeminiOcr(
        `text:${filename}`,
        () => geminiFile.extractTextWithGemini(localPath, filename, prompt, {
            cancellationCheck: options?.cancellationCheck,
        }),
        options?.cancellationCheck,
    );
}

export async function extractTextWithDocumentOcrBatch(
    inputs: DocumentBatchOcrInput[],
    prompt: string,
    options?: { cancellationCheck?: DocumentOcrCancellationCheck },
): Promise<Record<string, string>> {
    if (getDocumentOcrProvider() === "gemini") {
        return runGeminiOcr(
            `text_batch:${inputs.map(input => input.id).join(",")}`,
            () => geminiFile.extractTextWithGeminiBatch(inputs, prompt, options),
            options?.cancellationCheck,
        );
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
    return runGeminiOcr(
        `layout_batch:${inputs.map(input => input.id).join(",")}`,
        () => geminiFile.extractLayoutWithGeminiBatch(inputs, prompt, options),
        options?.cancellationCheck,
    );
}
