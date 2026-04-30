import sys
import re

content = open('d:\\FLOWMIND\\FlowMind_MutiLLMAPP\\backend\\services\\api-gateway\\src\\modules\\chat\\legal-stream.controller.ts', 'r', encoding='utf-8').read()
content = content.replace('import { uploadToGemini, deleteGeminiFile } from "../cases/gemini-file";', 'import { uploadToGemini, deleteGeminiFile, extractTextWithGemini } from "../cases/gemini-file";')
content = content.replace("const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);", "const GEMINI_NATIVE_FILE_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.md', '.csv', '.xml']);")

pattern = r'const mammoth = await import\("mammoth"\);\s+const buf = require\("fs"\)\.readFileSync\(doc\.storagePath\);\s+const result = await mammoth\.extractRawText\(\{ buffer: buf \}\);\s+extractedText = result\.value;'
content = re.sub(pattern, r'extractedText = await extractTextWithGemini(doc.storagePath, doc.filename);', content)

open('d:\\FLOWMIND\\FlowMind_MutiLLMAPP\\backend\\services\\api-gateway\\src\\modules\\chat\\legal-stream.controller.ts', 'w', encoding='utf-8').write(content)
