const fs = require('fs');
let content = fs.readFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', 'utf8');

const plainTextExtsRegex = /const PLAIN_TEXT_EXTS[\s\S]*?continue;\s*\}/;
content = content.replace(plainTextExtsRegex, '');

fs.writeFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', content, 'utf8');
console.log("Done");
