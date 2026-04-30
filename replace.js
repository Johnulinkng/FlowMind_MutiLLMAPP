const fs = require('fs');
let content = fs.readFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', 'utf8');

content = content.replace(
  'import { uploadToGemini, deleteGeminiFile } from "../cases/gemini-file";',
  'import { uploadToGemini, deleteGeminiFile, extractTextWithGemini } from "../cases/gemini-file";'
);

content = content.replace(
  "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);",
  "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.md', '.csv', '.xml']);"
);

const mammothBlock = `const mammoth = await import("mammoth");
                             const buf = require("fs").readFileSync(doc.storagePath);
                             const result = await mammoth.extractRawText({ buffer: buf });
                             extractedText = result.value;`;

const newBlock = `extractedText = await extractTextWithGemini(doc.storagePath, doc.filename);`;

content = content.replace(mammothBlock, newBlock);

fs.writeFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', content, 'utf8');
console.log("Done");
