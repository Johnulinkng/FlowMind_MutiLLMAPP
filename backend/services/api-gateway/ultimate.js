
const fs = require("fs");

let app = fs.readFileSync("backend/services/api-gateway/src/app.module.ts", "utf8");
if (!app.includes("document.processor")) {
  app = app.replace(
      `import { DocumentsService } from "./modules/cases/documents.service";`,
      `import { DocumentsService } from "./modules/cases/documents.service";\\nimport { DocumentProcessor } from "./modules/cases/document.processor";`.replace(/\\n/g, "\\n")
  );
  app = app.replace(
      `DocumentsService,`,
      `DocumentsService,\\n    DocumentProcessor,`.replace(/\\n/g, "\\n")
  );
  fs.writeFileSync("backend/services/api-gateway/src/app.module.ts", app);
}

let docText = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");
if (!docText.includes("DocumentProcessor")) {
    // Standardize to \n for internal use
    docText = docText.replace(/\\r\\n/g, "\\n");

    docText = docText.replace(
        \`import * as mammoth from "mammoth";\`,
        \`import * as mammoth from "mammoth";\\nimport { forwardRef, Inject } from "@nestjs/common";\\nimport { XMLParser } from "fast-xml-parser";\\nimport { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";\\nimport { DocumentProcessor } from "./document.processor";\`
    );

    docText = docText.replace(
        \`private readonly agentClientService: AgentClientService\\n    ) { }\`,
        \`private readonly agentClientService: AgentClientService,\\n        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor\\n    ) { }\`
    );

    docText = docText.replace(
        \`    async uploadDocumentBase64(\\n        caseId: string,\\n        lawyerId: string,\\n        filename: string,\\n        base64Content: string\\n    ): Promise<StoredDocument> {\`,
        \`    async uploadDocumentBase64(\\n        caseId: string,\\n        lawyerId: string,\\n        filename: string,\\n        base64Content: string,\\n        intent: "vectorize" | "agent_read" = "vectorize"\\n    ): Promise<StoredDocument> {\`
    );

    docText = docText.replace(
        \`            await this.store.fileRegistry.insertOne({\\n                raw_hash: rawHash,\\n                doc_id: id,\\n                rag_status: "not_indexed",\\n                rag_namespace: caseId\\n            });\`,
        \`            await this.store.fileRegistry.insertOne({\\n                 raw_hash: rawHash,\\n                 content_hash: null as any,\\n                 doc_id: id,\\n                 gemini_uri: null as any,\\n                 gemini_uri_expires_at: null as any,\\n                 rag_status: intent === "vectorize" ? "pending" : "not_indexed",\\n                 rag_namespace: caseId\\n             });\`
    );

    let oldProc = \`            // Async Background Processing: Document Parsing, Chunking, and Embedding (M4 decoupled flow)\\n            setImmediate(() => {\\n                this.processDocument(doc.id, caseId, storagePath, filename, docType).catch(err => {\\n                    console.error(\\\`Failed to process document \\\${doc.id}\\\`, err);\\n                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\\n                });\\n            });\`;
    let newProc = \`            if (intent === "vectorize") {\\n                this.documentProcessor.addEmbeddingJob({\\n                    docId: doc.id, caseId, storagePath, filename, docType\\n                }).catch((err: any) => {\\n                    console.error(\\\`Failed to process document \\\${doc.id}\\\`, err);\\n                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\\n                });\\n            } else {\\n                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });\\n            }\`;
    
    docText = docText.replace(oldProc, newProc);

    docText = docText.replace(\`private async processDocument(\`, \`async processDocumentInternal(\`);

    // convert back to \n
    fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", docText);
}

