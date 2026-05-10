const fs = require('fs');
const text = fs.readFileSync('/root/FlowMind/q4_out.txt', 'utf8');
const regex = /```json:oa_options\s*\n([\s\S]*?)```/;
const match = text.match(regex);
console.log(match ? 'Match successful' : 'Match failed');
if (match) {
    try {
        const parsed = JSON.parse(match[1]);
        console.log('JSON parse successful');
        console.log('Question:', parsed.question);
    } catch(e) {
        console.log('JSON parse failed', e.message);
    }
}
