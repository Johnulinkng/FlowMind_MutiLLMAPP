require('dotenv').config({ path: 'd:\\FLOWMIND\\FlowMind_MutiLLMAPP\\deploy\\.env' });
const { GoogleGenAI } = require('@google/genai');
const fs = require('fs');

async function test() {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    try {
        let file = await ai.files.get({ name: 'files/9vspi203kua9' });
        
        const response = await ai.models.generateContent({
            model: "gemini-3.1-pro-preview",
            contents: [
                {
                    role: "user",
                    parts: [
                        { fileData: { fileUri: file.uri, mimeType: file.mimeType } },
                        { text: "extract text" },
                    ],
                },
            ],
        });
        console.log('Response:', response.text());
    } catch (e) {
        console.error('Error:', e.message);
    }
}
test();
