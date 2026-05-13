import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildTerminologyEditExtractionPrompt } from "../prompts";

export interface TerminologyEditExtractionRequest {
    sourceParagraph: string;
    originalTarget: string;
    revisedTarget: string;
    edits?: { before: string; after: string }[];
}

export interface TerminologyEditTermCandidate {
    zh: string;
    en: string;
    previousEn?: string;
    confidence?: number;
    note?: string;
}

function truncate(text: string, max = 4000): string {
    const clean = String(text || "").trim();
    return clean.length <= max ? clean : `${clean.slice(0, max)}...`;
}

function parseJsonObject(raw: string): any {
    const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const first = stripped.indexOf("{");
    const last = stripped.lastIndexOf("}");
    const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;
    return JSON.parse(candidate);
}

function normalizeCandidate(value: any): TerminologyEditTermCandidate | null {
    const zh = typeof value?.zh === "string" ? value.zh.trim() : "";
    const en = typeof value?.en === "string" ? value.en.trim() : "";
    if (!zh || !en) return null;

    const confidence = Number(value?.confidence);
    return {
        zh,
        en,
        ...(typeof value?.previousEn === "string" && value.previousEn.trim()
            ? { previousEn: value.previousEn.trim() }
            : {}),
        ...(Number.isFinite(confidence) ? { confidence: Math.max(0, Math.min(1, confidence)) } : {}),
        ...(typeof value?.note === "string" && value.note.trim() ? { note: value.note.trim() } : {}),
    };
}

export async function extractTerminologyFromEdit(
    payload: TerminologyEditExtractionRequest
): Promise<{ terms: TerminologyEditTermCandidate[] }> {
    console.log(`[TerminologyExtraction] Received request for source: ${payload.sourceParagraph.substring(0, 30)}...`);
    const sourceParagraph = truncate(payload.sourceParagraph);
    const originalTarget = truncate(payload.originalTarget);
    const revisedTarget = truncate(payload.revisedTarget);
    const edits = Array.isArray(payload.edits)
        ? payload.edits.slice(0, 20).map((edit) => ({
            before: truncate(edit.before, 240),
            after: truncate(edit.after, 240),
        }))
        : [];

    if (!sourceParagraph || !originalTarget || !revisedTarget || originalTarget === revisedTarget) {
        console.log(`[TerminologyExtraction] Skipping request due to missing/identical inputs`);
        return { terms: [] };
    }

    try {
        console.log(`[TerminologyExtraction] Calling LLM with model: ${resolveModelByRole("extraction")}`);
        const response = await chatCompletion(
            resolveModelByRole("extraction"),
            [
                { role: "system", content: buildTerminologyEditExtractionPrompt() },
                {
                    role: "user",
                    content: JSON.stringify({
                        sourceParagraph,
                        originalTarget,
                        revisedTarget,
                        edits,
                    }),
                },
            ],
            undefined,
            2048,
            0,
            { responseFormat: { type: "json_object" } }
        );
        const raw = response.choices[0]?.message?.content;
        if (typeof raw !== "string" || !raw.trim()) return { terms: [] };

        const parsed = parseJsonObject(raw);
        const rows: any[] = Array.isArray(parsed?.terms) ? parsed.terms : [];
        const terms = rows
            .map(normalizeCandidate)
            .filter((term): term is TerminologyEditTermCandidate => Boolean(term))
            .slice(0, 5);
        return { terms };
    } catch (err: any) {
        console.warn(`[TerminologyExtraction] failed: ${err?.message || err}`);
        return { terms: [] };
    }
}
