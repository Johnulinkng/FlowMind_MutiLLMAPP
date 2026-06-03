"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveDocumentOcrProvider = resolveDocumentOcrProvider;
exports.getDocumentOcrProvider = getDocumentOcrProvider;
exports.extractTextWithDocumentOcr = extractTextWithDocumentOcr;
const env_1 = require("../../common/env");
const arkFile = require("./ark-file");
const geminiFile = require("./gemini-file");
function resolveDocumentOcrProvider(rawValue) {
    const normalized = (rawValue || "").trim().toLowerCase();
    if (normalized === "ark")
        return "ark";
    if (normalized === "gemini" || normalized === "")
        return "gemini";
    console.warn(`[DocumentOCR] Unsupported DOCUMENT_OCR_PROVIDER='${rawValue}', fallback to gemini`);
    return "gemini";
}
function getDocumentOcrProvider() {
    return resolveDocumentOcrProvider(process.env.DOCUMENT_OCR_PROVIDER || env_1.env.DOCUMENT_OCR_PROVIDER);
}
async function extractTextWithDocumentOcr(localPath, filename, prompt, options) {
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
