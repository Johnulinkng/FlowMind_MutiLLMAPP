const fs = require('fs');

async function run() {
    const { extractTerminologyFromSource } = await import('file:///' + 'd:/FLOWMIND/FlowMind_MutiLLMAPP/backend/services/agent-orchestrator/dist/legal/tasks/terminology-extraction.js');
    
    console.time("terminologyExtraction");
    const existingTerminology = [];
    for (let i = 0; i < 5000; i++) {
        existingTerminology.push({
            terms: { zh: `术语${i}`, en: `term${i}` }
        });
    }

    const payload = {
        sourceText: "本发明公开了一种通信装置，包括处理器和存储介质。",
        sourceLanguage: "zh",
        targetLanguage: "en",
        existingTerminology,
        maxTerms: 10
    };

    const res = await extractTerminologyFromSource(payload);
    console.timeEnd("terminologyExtraction");
    console.log("Result:", JSON.stringify(res, null, 2));
}

run().catch(console.error);
