import {
    buildBilingualTranslatorPrompt,
    buildMemoryAnalyzerPrompt,
    buildOANoticeExtractionPrompt,
    buildPatentExtractionPrompt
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

export async function processDocumentExtraction(type: string, text: string) {
    let prompt = "";
    if (type === "translation") {
        prompt = buildBilingualTranslatorPrompt();
    } else if (type === "patent_app") {
        prompt = buildPatentExtractionPrompt();
    } else if (type === "oa_notice") {
        prompt = buildOANoticeExtractionPrompt();
    } else {
        return null;
    }

    const messages: LLMMessage[] = [
        { role: "system", content: prompt },
        { role: "user", content: `TEXT: ${text.substring(0, 80000)}` }
    ];

    try {
        const response = await chatCompletion(resolveModelByRole("extraction"), messages, undefined, 8192);
        let content = response.choices[0]?.message?.content || "";
        if (typeof content === "string") {
            content = content.replace(/```json/g, "").replace(/```/g, "").trim();
            const parsed = safeParseJSON(content);
            if (!parsed) {
                console.warn(`[ExtractionTask] JSON parse failed for ${type}, returning null`);
            }
            return parsed;
        }
    } catch (err) {
        console.error(`[ExtractionTask] Failed to process ${type}:`, err);
        // Don't rethrow — extraction failure is non-critical, main translation still works
        return null;
    }
    return null;
}

export async function processMemoryAnalysis(lawyerId: string, conversation: string, existingPrefs: string) {
    const prompt = buildMemoryAnalyzerPrompt(existingPrefs, conversation);
    const messages: LLMMessage[] = [
        { role: "system", content: prompt },
        { role: "user", content: "Analyze the conversation above and output updated key-value JSON preferences." }
    ];

    try {
        const response = await chatCompletion(resolveModelByRole("supervisor"), messages, undefined, 2048);
        return response.choices[0]?.message?.content || "";
    } catch (err) {
        console.error(`[MemoryAnalysisTask] Failed to process memory for ${lawyerId}:`, err);
        throw err;
    }
}
