
const fs = require("fs");
let doc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");
doc = doc.replace(
    `            } else {\n                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });\n        const doc = await this.store.documents.findOne({ id: docId });`,
    `            } else {\n                 await this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "completed" } });\n            }\n        }\n\n        return doc;\n    }\n\n    async getDocument(docId: string): Promise<StoredDocument> {\n        const doc = await this.store.documents.findOne({ id: docId });`
);
// Wait, the original method text is "async getDocument(docId: string)"
fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", doc);

