const fs = require('fs');
let content = fs.readFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', 'utf8');

// 1. Import
content = content.replace(
  /import\s*\{\s*uploadToGemini,\s*deleteGeminiFile\s*\}\s*from\s*"\.\.\/cases\/gemini-file";/,
  'import { uploadToGemini, deleteGeminiFile, extractTextWithGemini } from "../cases/gemini-file";'
);

// 2. Add txt
content = content.replace(
  /const\s*GEMINI_NATIVE_FILE_EXTS\s*=\s*new\s*Set\(\[\'\.pdf\',\s*\'\.png\',\s*\'\.jpg\',\s*\'\.jpeg\',\s*\'\.webp\'\]\);/,
  "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.md', '.csv', '.xml']);"
);

// 3. Remove PLAIN_TEXT_EXTS
content = content.replace(/const\s*PLAIN_TEXT_EXTS\s*=\s*new\s*Set\(\[\'\.txt\',\s*\'\.md\'\]\);/, '');

// Remove if block
content = content.replace(/if\s*\(\s*PLAIN_TEXT_EXTS\.has\(ext\)\s*\)\s*\{[\s\S]*?continue;\s*\}/, '');

// 4. Replace mammoth
content = content.replace(/const\s*mammoth\s*=\s*await\s*import\("mammoth"\);[\s\S]*?extractedText\s*=\s*result\.value;/, 'extractedText = await extractTextWithGemini(doc.storagePath, doc.filename);');

fs.writeFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', content, 'utf8');
console.log("Done regex replacing");
