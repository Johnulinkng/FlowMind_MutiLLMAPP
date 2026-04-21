
const fs = require("fs");
let app = fs.readFileSync("backend/services/api-gateway/src/app.module.ts", "utf8");
// remove duplicate imports if any
app = app.replace(/import \{ DocumentProcessor \} from "\.\/modules\/cases\/document\.processor";\nimport \{ DocumentProcessor \} from "\.\/modules\/cases\/document\.processor";/g, `import { DocumentProcessor } from "./modules/cases/document.processor";`);
app = app.replace(/DocumentProcessor,\n    DocumentProcessor,/g, `DocumentProcessor,`);
fs.writeFileSync("backend/services/api-gateway/src/app.module.ts", app);

let doc = fs.readFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", "utf8");
// Fix the call to this.processDocument which still existed inside setImmediate because my regex missed it
doc = doc.replace(/setImmediate\(\(\) => \{[\s\S]*?this\.processDocument.*?parseStatus.*?\n\s+\}\);\n\s+\}\);\n\s+\} else {/g, `this.documentProcessor.addEmbeddingJob({ docId: doc.id, caseId, storagePath, filename, docType }).catch(err => {
                        console.error(\`Failed to process document \${doc.id}\`, err);
                        this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });
                    });
            } else {`);
fs.writeFileSync("backend/services/api-gateway/src/modules/cases/documents.service.ts", doc);

