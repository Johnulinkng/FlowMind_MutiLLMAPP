
const fs = require("fs");
let buf = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");
let lines = buf.split("\n");
for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes("this.processDocument(doc.id, caseId, storagePath, filename, docType)")) {
        lines[i] = lines[i].replace("this.processDocument(doc.id, caseId, storagePath, filename, docType)", "this.documentProcessor.addEmbeddingJob({docId: doc.id, caseId, storagePath, filename, docType})");
        lines[i] = lines[i].replace("err =>", "(err: any) =>");
        lines[i-1] = "// BullMQ Enqueued"; // Delete setImmediate line
        lines[i+3] = "            }"; // Fix closing brace of setImmediate
    }
}
fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", lines.join("\n"));

