
const fs = require("fs");

let proc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/document.processor.ts", "utf8");
proc = proc.replace("private worker: Worker;", "private worker!: Worker;");
fs.writeFileSync("backend/services/api-gateway/src/modules/cases/document.processor.ts", proc);

let doc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");

// Re-apply the intent P0 missing placeholders
doc = doc.replace(
    `async uploadDocumentBase64(\n        caseId: string,\n        lawyerId: string,\n        filename: string,\n        base64Content: string\n    ): Promise<StoredDocument> {`,
    `async uploadDocumentBase64(\n        caseId: string,\n        lawyerId: string,\n        filename: string,\n        base64Content: string,\n        intent: "vectorize" | "agent_read" = "vectorize"\n    ): Promise<StoredDocument> {`
);

doc = doc.replace(
    `            await this.store.fileRegistry.insertOne({\n                raw_hash: rawHash,\n                doc_id: id,\n                rag_status: "not_indexed",\n                rag_namespace: caseId\n            });\n\n            // Async Background Processing: Document Parsing, Chunking, and Embedding (M4 decoupled flow)\n            setImmediate(() => {\n                this.processDocument(doc.id, caseId, storagePath, filename, docType).catch(err => {\n                    console.error(\`Failed to process document \${doc.id}\`, err);\n                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\n                });\n            });\n        }`,
    `            await this.store.fileRegistry.insertOne({\n                 raw_hash: rawHash,\n                 content_hash: null as any,\n                 doc_id: id,\n                 gemini_uri: null as any,\n                 gemini_uri_expires_at: null as any,\n                 rag_status: intent === "vectorize" ? "pending" : "not_indexed",\n                 rag_namespace: caseId\n            });\n\n            if (intent === "vectorize") {\n                // BullMQ serialized queue processing\n                this.documentProcessor.addEmbeddingJob({\n                    docId: doc.id, caseId, storagePath, filename, docType\n                }).catch(err => {\n                    console.error(\`Failed to process document \${doc.id}\`, err);\n                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\n                });\n            } else {\n                await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });\n            }\n        }`
);

fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", doc);

