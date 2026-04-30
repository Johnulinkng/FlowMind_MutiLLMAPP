require('dotenv').config({ path: 'd:\\FLOWMIND\\FlowMind_MutiLLMAPP\\deploy\\.env' });
const { GoogleGenAI } = require('@google/genai');
const fs = require('fs');

async function test() {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    fs.writeFileSync('test.docx', 'test');
    try {
        const uploaded = await ai.files.upload({
            file: new Blob([fs.readFileSync('test.docx')], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
            config: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', displayName: 'test.docx' }
        });
        console.log('Upload success:', uploaded.name);
        
        let file = await ai.files.get({ name: uploaded.name });
        console.log('State:', file.state);
    } catch (e) {
        console.error('Error:', e.message);
    }
}
test();
