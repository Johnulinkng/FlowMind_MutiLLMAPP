const fs = require('fs');
const path = require('path');

const modelOverride = process.argv[2];
if (modelOverride) {
    process.env.LEGAL_MODEL_EXTRACTION = modelOverride;
}

async function run() {
    const { extractTerminologyFromSource } = await import('file:///' + path.resolve('backend/services/agent-orchestrator/dist/legal/tasks/terminology-extraction.js'));
    const sourceText = fs.readFileSync('test_patent_zh.txt', 'utf8');
    
    const payload = {
        sourceText,
        sourceLanguage: "zh",
        targetLanguage: "en",
        maxTerms: 10
    };

    const actualModel = process.env.LEGAL_MODEL_EXTRACTION;
    console.log(`\n--- Running with ${actualModel} ---`);
    console.time(actualModel);
    const res = await extractTerminologyFromSource(payload);
    console.timeEnd(actualModel);
    
    const outputData = `
# Output from ${actualModel}
${JSON.stringify(res, null, 2)}
`;
    fs.appendFileSync('terminology_quality_diff.md', outputData);
}

run().catch(console.error);
