import {
    buildBilingualTranslatorPrompt,
    buildMemoryAnalyzerPrompt,
    buildOANoticeExtractionPrompt,
    buildPatentExtractionPrompt
} from "../prompts";
import { chatCompletion, type LLMMessage } from "../llm/client";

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
        { role: "user", content: `TEXT: ${text.substring(0, 20000)}` }
    ];

    try {
        const response = await chatCompletion("openai/gpt-5.4", messages, undefined, 8192);
        let content = response.choices[0]?.message?.content || "";
        if (typeof content === "string") {
            content = content.replace(/```json/g, '').replace(/```/g, '').trim();
            return JSON.parse(content);
        }
    } catch (err) {
        console.error(`[ExtractionTask] Failed to process ${type}:`, err);
        throw err;
    }
    return null;
}

export async function processMemoryAnalysis(lawyerId: string, conversation: string, existingPrefs: string) {
    const prompt = buildMemoryAnalyzerPrompt(existingPrefs, conversation);
    const messages: LLMMessage[] = [
        { role: "system", content: prompt }
    ];

    try {
        const response = await chatCompletion("legal-supervisor", messages, undefined, 2048);
        return response.choices[0]?.message?.content || "";
    } catch (err) {
        console.error(`[MemoryAnalysisTask] Failed to process memory for ${lawyerId}:`, err);
        throw err;
    }
}
