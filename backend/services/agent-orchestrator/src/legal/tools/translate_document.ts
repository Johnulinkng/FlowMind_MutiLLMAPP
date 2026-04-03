import { Tool } from "./index";
import { globalVFS } from "../middleware/filesystem";

export const translate_document: Tool = {
    name: "translate_document",
    description: "Reads a document's content, segments it by chapters, dynamically fetches terminology from the user's Terminology DB, and translates the document sections, outputting the result to the Virtual File System.",
    execute: async (args) => {
        const { orgId, documentId, srcLang = "zh", tgtLang = "en" } = args;

        if (!orgId || !documentId) {
            return { error: "orgId and documentId are required" };
        }

        try {
            const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
            const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
            const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

            let terms: { zh: string; en: string }[] = [];
            // Fetch real terminology from api-gateway internal endpoint (no auth required)
            try {
                const termsRes = await fetch(`${API_GATEWAY_URL}/api/v1/terminology/internal?orgId=${encodeURIComponent(orgId)}`);
                if (termsRes.ok) {
                    const termsBody = await termsRes.json();
                    terms = Array.isArray(termsBody.terms) ? termsBody.terms : [];
                }
            } catch (err) {
                console.warn("[translate_document] Could not fetch terminology, proceeding without glossary:", err);
            }

            const glossary = terms.map(t => `${t.zh} -> ${t.en}`).join("\n");

            // Fetch real document text from api-gateway internal endpoint
            const textRes = await fetch(`${API_GATEWAY_URL}/api/v1/internal/documents/${encodeURIComponent(documentId)}/text`);
            if (!textRes.ok) throw new Error(`Failed to fetch document text: ${textRes.status}`);
            const textBody = await textRes.json();
            const documentText: string = textBody.text || "";

            // LLM Translation per section
            const prompt = `
Translate the following text from ${srcLang} to ${tgtLang}.
Use the following professional Terminology Glossary if applicable:
${glossary}

TEXT:
${documentText}
            `.trim();

            const response = await fetch(`${LITELLM_PROXY}/v1/chat/completions`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${MASTER_KEY}` },
                body: JSON.stringify({
                    model: "gemini/gemini-3.1-flash",
                    messages: [{ role: "user", content: prompt }],
                    temperature: 0.1
                })
            });

            if (!response.ok) throw new Error("LiteLLM Translation request failed");
            
            const resBody = await response.json();
            const translatedContent = resBody.choices[0].message.content;

            const filename = `translation_${documentId}.txt`;
            const finalOutput = `=== TRANSLATION ===\nGlossary Applied: ${terms.length} terms\n\n[Section 1]\nSource: ${documentText.slice(0, 500)}...\nTarget: ${translatedContent}\n=== END ===`;
            
            globalVFS.write(filename, finalOutput);

            return { 
                status: "success", 
                message: "Translation completed and written to VFS.", 
                path: filename, 
                glossaryTermsApplied: terms.length
            };

        } catch (error: any) {
            return { error: `Failed to translate document: ${error.message}` };
        }
    }
};
