
$doc = Get-Content d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\modules\cases\documents.service.ts
$doc = $doc -replace "import { Injectable, NotFoundException } from `"@nestjs/common`";", "import { Injectable, NotFoundException, forwardRef, Inject } from `"@nestjs/common`";`nimport { XMLParser } from `"fast-xml-parser`";`nimport { RecursiveCharacterTextSplitter } from `"@langchain/textsplitters`";`nimport { DocumentProcessor } from `"./document.processor`";"
$doc = $doc -replace "private readonly agentClientService: AgentClientService", "private readonly agentClientService: AgentClientService,`n        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor"
$doc = $doc -replace "private async processDocument", "async processDocumentInternal"
$doc = $doc -replace "setImmediate\(\(\) => \{", "this.documentProcessor.addEmbeddingJob({ docId: doc.id, caseId, storagePath, filename, docType });`n            /*setImmediate(() => {"
$doc = $doc -replace "console.error\(\`Failed to process document \$\{doc.id\}\`, err\);`n                        this.store.documents.updateOne\(\{ id: doc.id \}, \{ `$set: \{ parseStatus: `"failed`" \} \}\);`n                    \}\);`n                \}\);", "console.error(`Failed to process document ${doc.id}`, err);`n                        this.store.documents.updateOne({ id: doc.id }, { `$set: { parseStatus: `"failed`" } });`n                    });`n                });*/"
Set-Content d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\modules\cases\documents.service.ts $doc

