
const fs = require("fs")
let app = fs.readFileSync("backend/services/api-gateway/src/app.module.ts", "utf8")
if(!app.includes("document.processor")) {
  app = app.replace(`import { DocumentsService } from "./modules/cases/documents.service";`, `import { DocumentsService } from "./modules/cases/documents.service";\nimport { DocumentProcessor } from "./modules/cases/document.processor";`)
  app = app.replace(`DocumentsService,`, `DocumentsService,\n    DocumentProcessor,`)
  fs.writeFileSync("backend/services/api-gateway/src/app.module.ts", app)
}

let svc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8")
if(!svc.includes("document.processor")) {
  svc = svc.replace(
    `import * as mammoth from "mammoth";`,
    `import * as mammoth from "mammoth";\nimport { forwardRef, Inject } from "@nestjs/common";\nimport { XMLParser } from "fast-xml-parser";\nimport { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";\nimport { DocumentProcessor } from "./document.processor";`
  )
  svc = svc.replace(
    `private readonly agentClientService: AgentClientService\n    ) { }`, 
    `private readonly agentClientService: AgentClientService,\n        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor\n    ) { }`
  )
  // Fix base64 upload explicitly
  let uploadBase = svc.indexOf("uploadDocumentBase64(");
  svc = svc.substring(0, uploadBase) + svc.substring(uploadBase).replace(
    /uploadDocumentBase64\([\s\S]*?\): Promise<StoredDocument> \{/,
    `uploadDocumentBase64(\n        caseId: string,\n        lawyerId: string,\n        filename: string,\n        base64Content: string,\n        intent: "vectorize" | "agent_read" = "vectorize"\n    ): Promise<StoredDocument> {`
  )

  let insertRegistry = svc.indexOf("rag_status: \"not_indexed\",");
  if(insertRegistry > -1) {
     svc = svc.substring(0, insertRegistry - 50) + svc.substring(insertRegistry - 50).replace(
        /rag_status: "not_indexed",\n\s*rag_namespace: caseId\n\s*}\);/,
        `content_hash: null as any,\n                 gemini_uri: null as any,\n                 gemini_uri_expires_at: null as any,\n                 rag_status: intent === "vectorize" ? "pending" : "not_indexed",\n                 rag_namespace: caseId\n             });`
     )
  }

  // Find setImmediate block
  svc = svc.replace(/setImmediate\(\(\) => \{[\s\S]*?this\.processDocument\([\s\S]*?parseStatus.*\n.*\n.*\n.*\n\s*\}\);/g, `
            if (intent === "vectorize") {
                this.documentProcessor.addEmbeddingJob({
                    docId: doc.id, caseId, storagePath, filename, docType
                }).catch(err => {
                    console.error(\`Failed to process document \${doc.id}\`, err);
                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
                });
            } else {
                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });
            }
        `);

  svc = svc.replace(`private async processDocument(`, `public async processDocumentInternal(`);
  
  fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", svc)
}

