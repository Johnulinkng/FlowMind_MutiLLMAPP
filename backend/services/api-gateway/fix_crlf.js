
const fs = require("fs");
let doc = fs.readFileSync("src/modules/cases/documents.service.ts", "utf8").replace(/\r\n/g, "\n");
doc = doc.replace(/setImmediate\(\(\) => \{\n\s*this\.processDocument.*?parseStatus: "failed" \} \}\);\n\s*\}\);\n\s*\}\);/, \`            if (intent === "vectorize") {
                this.documentProcessor.addEmbeddingJob({
                    docId: doc.id, caseId, storagePath, filename, docType
                }).catch((err: any) => {
                    console.error(\\\`Failed to process document \\\${doc.id}\\\`, err);
                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
                });
            } else {
                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });
            }\`);
// Let just use simpler replace
doc = doc.replace(/setImmediate\(\(\) => \{\n\s+this\.processDocument[\s\S]*?\}\);\n            \}\);/, \`            if (intent === "vectorize") {
                this.documentProcessor.addEmbeddingJob({
                    docId: doc.id, caseId, storagePath, filename, docType
                }).catch((err: any) => {
                    console.error(\\\`Failed to process document \\\${doc.id}\\\`, err);
                    this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
                });
            } else {
                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });
            }\`);

fs.writeFileSync("src/modules/cases/documents.service.ts", doc);

