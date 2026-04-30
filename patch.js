
const fs = require('fs');
const p = 'd:/FLOWMIND/FlowMind_MutiLLMAPP/frontend/web/src/components/agent/chat-column.tsx';
let txt = fs.readFileSync(p, 'utf8');

txt = txt.replace(
  '{ setFilePreview({ filename, text: previewCache[docId] }); return; }',
  '{ setFilePreview({ filename, text: previewCache[docId]! }); return; }'
);

fs.writeFileSync(p, txt, 'utf8');

