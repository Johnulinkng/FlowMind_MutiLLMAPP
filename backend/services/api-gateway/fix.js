const fs = require('fs');

// Fix app.module.ts
let app = fs.readFileSync('src/app.module.ts', 'utf8');
app = app.replace(/import { DocumentProcessor } from ".\/modules\/cases\/document.processor";\n?/g, '');
app = app.replace('import { DocumentsService } from "./modules/cases/documents.service";', 'import { DocumentsService } from "./modules/cases/documents.service";\nimport { DocumentProcessor } from "./modules/cases/document.processor";');

app = app.replace(/DocumentProcessor,\n\s*DocumentProcessor,/g, 'DocumentProcessor,');
app = app.replace(/DocumentProcessor,/g, '');
app = app.replace('DocumentsService,', 'DocumentsService,\n    DocumentProcessor,');

fs.writeFileSync('src/app.module.ts', app);
console.log('Fixed app.module.ts');

// Fix documents.service.ts
let doc = fs.readFileSync('src/modules/cases/documents.service.ts', 'utf8');
doc = doc.replace(/setImmediate\(\(\) => \{[\s\S]*?this\.processDocument\([\s\S]*?\} else \{/g, `this.documentProcessor.addEmbeddingJob({ docId: doc.id, caseId, storagePath, filename, docType }).catch(err => {\n                        console.error(\`Failed to process document \${doc.id}\`, err);\n                        this.store.documents.updateOne({ id: doc.id }, { $set: { parseStatus: "failed" } });\n                    });\n            } else {`);
fs.writeFileSync('src/modules/cases/documents.service.ts', doc);
console.log('Fixed documents.service.ts');
