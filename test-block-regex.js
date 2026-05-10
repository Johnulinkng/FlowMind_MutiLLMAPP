const fs = require('fs');
const text = fs.readFileSync('/root/FlowMind/q4_out.txt', 'utf8');
const blockRegex = /```json:oa_options\s*\n([\s\S]*?)\n\s*```/;
const blockMatch = text.match(blockRegex);
console.log(blockMatch ? 'blockMatch successful' : 'blockMatch failed');
if (blockMatch) {
    try {
        const parsed = JSON.parse(blockMatch[1]);
        console.log('JSON parse successful');
    } catch(e) {
        console.log('JSON parse failed', e.message);
    }
}
