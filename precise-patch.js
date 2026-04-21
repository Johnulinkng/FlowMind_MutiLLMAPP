
const fs = require("fs");

// 1. app.module.ts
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

// 2. documents.service.ts
let doc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");
if (!doc.includes("DocumentProcessor")) {
    doc = doc.replace(
        `import * as mammoth from "mammoth";`,
        `import * as mammoth from "mammoth";\nimport { forwardRef, Inject } from "@nestjs/common";\nimport { XMLParser } from "fast-xml-parser";\nimport { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";\nimport { DocumentProcessor } from "./document.processor";`
    );
    
    doc = doc.replace(
        `private readonly agentClientService: AgentClientService\n    ) { }`,
        `private readonly agentClientService: AgentClientService,\n        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor\n    ) { }`
    );
    
    doc = doc.replace(
        `private async processDocument(docId: string, caseId: string, filePath: string, filename: string, docType: string) {`,
        `async processDocumentInternal(docId: string, caseId: string, filePath: string, filename: string, docType: string) {`
    );

    const oldBlock = `// Async Background Processing: Document Parsing, Chunking, and Embedding (M4 decoupled flow)\n                setImmediate(() => {\n                    this.processDocument(doc.id, caseId, storagePath, filename, docType).catch(err => {\n                        console.error(\`Failed to process document \${doc.id}\`, err);\n                        this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\n                    });\n                });`;

    const newBlock = `// BullMQ serialized queue processing\n                this.documentProcessor.addEmbeddingJob({\n                    docId: doc.id, caseId, storagePath, filename, docType\n                }).catch(err => {\n                    console.error(\`Failed to queue document \${doc.id}\`, err);\n                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\n                });`;

    doc = doc.replace(oldBlock, newBlock);

    fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", doc);
    console.log("Patched documents.service.ts");
}

