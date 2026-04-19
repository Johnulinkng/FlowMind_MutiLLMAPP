const fs = require('fs');

let doc = fs.readFileSync('backend/services/api-gateway/src/modules/cases/documents.service.ts', 'utf8');
let lines = doc.split('\n');

let new_lines = [];
let skip = false;

for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    if (line.startsWith('import * as mammoth from "mammoth";') && !doc.includes("DocumentProcessor")) {
        new_lines.push(line);
        new_lines.push('import { forwardRef, Inject } from "@nestjs/common";');
        new_lines.push('import { XMLParser } from "fast-xml-parser";');
        new_lines.push('import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";');
        new_lines.push('import { DocumentProcessor } from "./document.processor";');
        continue;
    }

    if (line.trim() === 'private readonly agentClientService: AgentClientService') {
        new_lines.push('        private readonly agentClientService: AgentClientService,');
        new_lines.push('        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor');
        continue;
    }

    if (line.includes('async uploadDocumentBase64(')) {
        new_lines.push('    async uploadDocumentBase64(');
        new_lines.push('        caseId: string,');
        new_lines.push('        lawyerId: string,');
        new_lines.push('        filename: string,');
        new_lines.push('        base64Content: string,');
        new_lines.push('        intent: "vectorize" | "agent_read" = "vectorize"');
        new_lines.push('    ): Promise<StoredDocument> {');
        skip = true;
        continue;
    }

    if (skip && line.includes('): Promise<StoredDocument> {')) {
        skip = false;
        continue;
    }
    if (skip) continue;

    if (line.includes('rag_status: "not_indexed",') && lines[i+1].includes('rag_namespace')) {
        new_lines.push('                 content_hash: null as any,');
        new_lines.push('                 gemini_uri: null as any,');
        new_lines.push('                 gemini_uri_expires_at: null as any,');
        new_lines.push('                 rag_status: intent === "vectorize" ? "pending" : "not_indexed",');
        continue;
    }

    if (line.includes('setImmediate(() => {') && lines[i+1].includes('this.processDocument(doc.id')) {
        new_lines.push('            if (intent === "vectorize") {');
        new_lines.push('                this.documentProcessor.addEmbeddingJob({');
        new_lines.push('                    docId: doc.id, caseId, storagePath, filename, docType');
        new_lines.push('                }).catch((err: any) => {');
        new_lines.push('                    console.error(`Failed to enqueue doc ${doc.id}`, err);');
        new_lines.push('                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });');
        new_lines.push('                });');
        new_lines.push('            } else {');
        new_lines.push('                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });');
        skip = true;
        continue;
    }

    if (skip && line.includes('});') && lines[i+1].includes('}') && lines[i+4].includes('return doc;')) {
        new_lines.push('            }');
        skip = false;
        continue;
    }

    if (line.includes('private async processDocument(')) {
        new_lines.push(line.replace('private async processDocument(', 'async processDocumentInternal('));
        continue;
    }

    if (!skip) {
        new_lines.push(line);
    }
}

fs.writeFileSync('backend/services/api-gateway/src/modules/cases/documents.service.ts', new_lines.join('\n'));
console.log('Patched documents.service.ts cleanly.');

let app = fs.readFileSync("backend/services/api-gateway/src/app.module.ts", "utf8");
if (!app.includes("DocumentProcessor")) {
    app = app.replace(
        `import { DocumentsService } from "./modules/cases/documents.service";`,
        `import { DocumentsService } from "./modules/cases/documents.service";\nimport { DocumentProcessor } from "./modules/cases/document.processor";`
    );
    app = app.replace(
        `DocumentsService,`,
        `DocumentsService,\n    DocumentProcessor,`
    );
    fs.writeFileSync("backend/services/api-gateway/src/app.module.ts", app);
    console.log("Patched app.module.ts");
}
