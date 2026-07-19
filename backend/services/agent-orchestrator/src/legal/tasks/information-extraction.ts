import {
    buildDocumentAutoArchivePrompt,
    buildDocumentCatalogExtractionPrompt,
    buildDocumentVisionOcrPrompt,
    buildMemoryAnalyzerPrompt,
} from "../prompts";
import { chatCompletion, type LLMMessage } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";

/**
 * JSON parser tolerant of raw control characters (newlines, tabs…) inside
 * string values — a common LLM output quirk.
 * Walks character by character and escapes control chars only when inside a
 * quoted JSON string, leaving structural whitespace untouched.
 */
/**
 * Attempt to recover a truncated JSON object by closing any open string/array/object.
 * This handles the common LLM truncation case where output is cut mid-string.
 */
function repairTruncatedJSON(raw: string): string {
    // Find the last complete section entry by trimming to the last complete object
    // Strategy: find the last '}' that closes a sections item, then close the array + root object
    const lastCompleteItem = raw.lastIndexOf('"}');
    if (lastCompleteItem === -1) return raw;
    const trimmed = raw.substring(0, lastCompleteItem + 2);
    // Count open brackets to determine what needs closing
    let opens = 0;
    let inStr = false;
    let esc = false;
    for (const ch of trimmed) {
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (!inStr) {
            if (ch === '[' || ch === '{') opens++;
            else if (ch === ']' || ch === '}') opens--;
        }
    }
    let closing = "";
    // We need to close: any open array item, then the sections array, then the root object
    // opens should be 2 at this point (root { and sections [)
    for (let i = 0; i < opens; i++) closing += (i === 0 ? "]" : "}");
    return trimmed + closing;
}

function safeParseJSON(raw: string): any {
    try {
        return JSON.parse(raw);
    } catch {
        let result = "";
        let inString = false;
        let escaped = false;
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i]!;
            if (escaped) {
                escaped = false;
                result += ch;
                continue;
            }
            if (ch === "\\") {
                escaped = true;
                result += ch;
                continue;
            }
            if (ch === "\"") {
                inString = !inString;
                result += ch;
                continue;
            }
            if (inString && ch < " ") {
                // Escape raw control characters inside string literals
                if (ch === "\n") result += "\\n";
                else if (ch === "\r") result += "\\r";
                else if (ch === "\t") result += "\\t";
                // silently drop other non-printable control chars
                continue;
            }
            result += ch;
        }
        try {
            return JSON.parse(result);
        } catch {
            // If still failing, try to repair truncated output
            try {
                return JSON.parse(repairTruncatedJSON(result));
            } catch {
                return null;
            }
        }
    }
}

export async function processDocumentExtraction(payload: {
    filename?: string;
    text?: string;
    sourceScope?: "catalog" | "full";
}) {
    const filename = String(payload?.filename || "未命名文件").trim();
    const text = String(payload?.text || "");
    const sourceScope = payload?.sourceScope === "full" ? "full" : "catalog";
    const prompt = buildDocumentCatalogExtractionPrompt();

    const messages: LLMMessage[] = [
        { role: "system", content: prompt },
        { role: "user", content: `文件名：${filename}\n读取范围：${sourceScope}\n\n文件内容：\n${text.substring(0, 80000)}` }
    ];

    try {
        const response = await chatCompletion(resolveModelByRole("extraction"), messages, undefined, 8192);
        let content = response.choices[0]?.message?.content || "";
        if (typeof content === "string") {
            content = content.replace(/```json/g, "").replace(/```/g, "").trim();
            const parsed = safeParseJSON(content);
            if (!parsed) {
                console.warn(`[ExtractionTask] JSON parse failed for ${filename}, returning null`);
            }
            return parsed;
        }
    } catch (err) {
        console.error(`[ExtractionTask] Failed to process ${filename}:`, err);
        // Catalog extraction is non-critical; the original file remains available.
        return null;
    }
    return null;
}

export async function processDocumentAutoArchive(payload: {
    document?: Record<string, unknown>;
    cases?: Array<Record<string, unknown>>;
}) {
    const messages: LLMMessage[] = [
        { role: "system", content: buildDocumentAutoArchivePrompt() },
        {
            role: "user",
            content: JSON.stringify({
                document: payload?.document || {},
                candidateCases: Array.isArray(payload?.cases) ? payload.cases.slice(0, 100) : [],
            }),
        },
    ];
    const response = await chatCompletion(resolveModelByRole("extraction"), messages, undefined, 1024);
    const content = response.choices[0]?.message?.content;
    if (typeof content !== "string") return null;
    return safeParseJSON(content.replaceAll("```json", "").replaceAll("```", "").trim());
}

export async function processDocumentVisionOcr(payload: {
    filename?: string;
    mimeType?: string;
    imageBase64?: string;
    pageNumber?: number;
    totalPages?: number;
}) {
    const filename = String(payload?.filename || "document-page.jpg").trim();
    const mimeType = String(payload?.mimeType || "image/jpeg").trim().toLowerCase();
    const imageBase64 = String(payload?.imageBase64 || "").trim();
    const pageNumber = Math.max(1, Math.floor(Number(payload?.pageNumber) || 1));
    const totalPages = Math.max(pageNumber, Math.floor(Number(payload?.totalPages) || pageNumber));
    const supportedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
    if (!supportedMimeTypes.has(mimeType)) throw new Error(`Unsupported vision OCR MIME type: ${mimeType}`);
    if (!imageBase64 || imageBase64.length > 20_000_000) throw new Error("Vision OCR image payload is empty or too large");

    const messages: LLMMessage[] = [
        { role: "system", content: buildDocumentVisionOcrPrompt(pageNumber, totalPages) },
        {
            role: "user",
            content: [{
                type: "image_url",
                image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: "high" },
            }],
        },
    ];
    const response = await chatCompletion(resolveModelByRole("vision"), messages, undefined, 12_000);
    const content = response.choices[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
        throw new Error(`Vision OCR returned no text for ${filename}`);
    }
    return { text: content.trim() };
}

export async function processMemoryAnalysis(lawyerId: string, conversation: string, existingPrefs: string) {
    const prompt = buildMemoryAnalyzerPrompt(existingPrefs, conversation);
    const messages: LLMMessage[] = [
        { role: "system", content: prompt },
        { role: "user", content: "Follow the system instructions and return only the updated preference list." }
    ];

    try {
        const response = await chatCompletion(resolveModelByRole("supervisor"), messages, undefined, 2048);
        return response.choices[0]?.message?.content || "";
    } catch (err) {
        console.error(`[MemoryAnalysisTask] Failed to process memory for ${lawyerId}:`, err);
        throw err;
    }
}
