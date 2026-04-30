const fs = require('fs');
let content = fs.readFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', 'utf8');

// 1. Import extractTextWithGemini
content = content.replace(
  'import { uploadToGemini, deleteGeminiFile } from "../cases/gemini-file";',
  'import { uploadToGemini, deleteGeminiFile, extractTextWithGemini } from "../cases/gemini-file";'
);

// 2. Add plain text extensions to GEMINI_NATIVE_FILE_EXTS
content = content.replace(
  "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);",
  "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.md', '.csv', '.xml']);"
);

// 3. Remove PLAIN_TEXT_EXTS block
const plainTextBlock = `                const PLAIN_TEXT_EXTS = new Set(['.txt', '.md']);`;
content = content.replace(plainTextBlock, '');

const plainTextIfBlock = `                if (PLAIN_TEXT_EXTS.has(ext)) {
                    try {
                        const info = await this.documentsService.getCachedDocumentInfo(docId);
                        extractedText = info.text?.trim() ?? "";
                        if (extractedText) {
                            const inlineText = extractedText.substring(0, MAX_INLINE_DOCUMENT_CHARS);
                            textDocBlocks.push(\`[附件文档: \${doc.filename}]\\n\${inlineText}\`);
                            if (resolvedDocId) {
                                write({ type: "vfs_update", data: { path: "source.txt", content: inlineText, ts: Date.now() } });
                            }
                        }
                    } catch (textErr: any) {
                        console.warn(\`[LegalStream] Source text unavailable for \${docId}:\`, textErr.message);
                    }
                    continue;
                }`;
content = content.replace(plainTextIfBlock, '');

// 4. Replace mammoth with Gemini
const mammothBlock = `                             const mammoth = await import("mammoth");
                             const buf = require("fs").readFileSync(doc.storagePath);
                             const result = await mammoth.extractRawText({ buffer: buf });
                             extractedText = result.value;`;
const geminiBlock = `                             extractedText = await extractTextWithGemini(doc.storagePath, doc.filename);`;
content = content.replace(mammothBlock, geminiBlock);

fs.writeFileSync('backend/services/api-gateway/src/modules/chat/legal-stream.controller.ts', content, 'utf8');
console.log("Done");
