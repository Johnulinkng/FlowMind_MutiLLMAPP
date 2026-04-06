import { Tool } from "./index";
import { globalVFS } from "../middleware/filesystem";
import { getBus } from "../stream/agent-bus";

// Max chars per translation segment — keeps each LLM call focused and fast
const SEGMENT_MAX_CHARS = 2000;

/** Split text into segments by paragraph boundaries, respecting max size */
function splitIntoSegments(text: string, maxChars = SEGMENT_MAX_CHARS): string[] {
    const paragraphs = text.split(/\n{2,}/).filter(p => p.trim().length > 0);
    const segments: string[] = [];
    let current = "";

    for (const para of paragraphs) {
        if (current.length + para.length + 2 > maxChars && current.length > 0) {
            segments.push(current.trim());
            current = para;
        } else {
            current = current ? `${current}\n\n${para}` : para;
        }
    }
    if (current.trim()) segments.push(current.trim());
    return segments.length > 0 ? segments : [text];
}

export const translate_document: Tool = {
    name: "translate_document",
    description: "Reads a document's full content, segments it, fetches terminology from the user's Terminology DB, and translates each segment sequentially — streaming results to the canvas in real time.",
    execute: async (args) => {
        const { orgId, documentId, srcLang = "zh", tgtLang = "en", __threadId } = args;

        if (!orgId || !documentId) {
            return { error: "orgId and documentId are required" };
        }

        const bus = __threadId ? getBus(__threadId) : undefined;

        try {
            const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
            const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
            const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

            // 1. Fetch terminology glossary
            let terms: { zh: string; en: string }[] = [];
            try {
                const termsRes = await fetch(`${API_GATEWAY_URL}/api/v1/terminology/internal?orgId=${encodeURIComponent(orgId)}`);
                if (termsRes.ok) {
                    const termsBody = await termsRes.json();
                    terms = Array.isArray(termsBody.terms) ? termsBody.terms : [];
                }
            } catch (err) {
                console.warn("[translate_document] Could not fetch terminology:", err);
            }
            const glossary = terms.length > 0
                ? terms.map(t => `${t.zh} -> ${t.en}`).join("\n")
                : "(no glossary)";

            // 2. Fetch full document text
            const textRes = await fetch(`${API_GATEWAY_URL}/api/v1/internal/documents/${encodeURIComponent(documentId)}/text`);
            if (!textRes.ok) throw new Error(`Failed to fetch document text: ${textRes.status}`);
            const textBody = await textRes.json();
            const documentText: string = textBody.text || "";

            if (!documentText.trim()) {
                return { error: "Document text is empty. The file may be a scanned image that could not be OCR'd." };
            }

            // 3. Split into segments
            const segments = splitIntoSegments(documentText);
            const filename = `translation_${documentId}.txt`;

            // 4. Signal canvas to open
            bus?.emit_canvas_intent("translation");

            // 5. Translate each segment, streaming results to canvas
            const translatedSegments: Array<{ source: string; target: string }> = [];
            let accumulatedOutput = `=== TRANSLATION ===\nGlossary Applied: ${terms.length} terms\nTotal Segments: ${segments.length}\n\n`;

            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                const segPrompt = `You are a professional legal/patent translator. Translate the following text from ${srcLang} to ${tgtLang} with full fidelity — translate every word, do not summarize or omit anything.

Terminology Glossary (apply these translations consistently):
${glossary}

TEXT TO TRANSLATE:
${seg}

Output ONLY the translated text, nothing else.`.trim();

                const response = await fetch(`${LITELLM_PROXY}/v1/chat/completions`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${MASTER_KEY}` },
                    body: JSON.stringify({
                        model: "openai/gpt-5.4",
                        messages: [{ role: "user", content: segPrompt }],
                        temperature: 0.1,
                        max_tokens: 4096,
                    }),
                    signal: AbortSignal.timeout(90000),
                });

                if (!response.ok) {
                    const errText = await response.text();
                    throw new Error(`Translation segment ${i + 1} failed: ${errText}`);
                }

                const resBody = await response.json();
                const translated = resBody.choices[0]?.message?.content?.trim() ?? "";
                translatedSegments.push({ source: seg, target: translated });

                // Append this segment to accumulated output and stream to canvas
                accumulatedOutput += `[Section ${i + 1}/${segments.length}]\nSource: ${seg}\nTarget: ${translated}\n\n`;
                globalVFS.write(filename, accumulatedOutput);
                bus?.emit_vfs(filename, accumulatedOutput);

                console.log(`[translate_document] Segment ${i + 1}/${segments.length} done (${translated.length} chars)`);
            }

            const finalOutput = accumulatedOutput + "=== END ===";
            globalVFS.write(filename, finalOutput);
            bus?.emit_vfs(filename, finalOutput);

            return {
                status: "success",
                message: `Translation completed: ${segments.length} segments translated.`,
                path: filename,
                glossaryTermsApplied: terms.length,
                segmentsCount: segments.length,
            };

        } catch (error: any) {
            console.error("[translate_document] Error:", error);
            return { error: `Failed to translate document: ${error.message}` };
        }
    }
};
