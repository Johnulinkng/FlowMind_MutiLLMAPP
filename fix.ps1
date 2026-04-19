
$content = Get-Content -Encoding UTF8 d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\app.module.ts

if ($content -notmatch "DocumentProcessor") {
    $content = $content -replace "import \{ DocumentsService \} from `"./modules/cases/documents.service`";", "import { DocumentsService } from `"./modules/cases/documents.service`";`nimport { DocumentProcessor } from `"./modules/cases/document.processor`";"
    $content = $content -replace "DocumentsService,", "DocumentsService,`n    DocumentProcessor,"
    Set-Content -Encoding UTF8 d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\app.module.ts $content
}

$doc = Get-Content -Encoding UTF8 d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\modules\cases\documents.service.ts
if ($doc -notmatch "documentProcessor") {
    $doc = $doc -replace "import \{ Injectable", "import { Injectable, forwardRef, Inject"
    $doc = $doc -replace "import \* as mammoth from `"mammoth`";", "import * as mammoth from `"mammoth`";`nimport { XMLParser } from `"fast-xml-parser`";`nimport { RecursiveCharacterTextSplitter } from `"@langchain/textsplitters`";`nimport { DocumentProcessor } from `"./document.processor`";"
    $doc = $doc -replace "private readonly agentClientService: AgentClientService", "private readonly agentClientService: AgentClientService,`n        @Inject(forwardRef(() => DocumentProcessor)) private readonly documentProcessor: DocumentProcessor"
    $doc = $doc -replace "private async processDocument", "async processDocumentInternal"
    
    $doc = $doc -replace "setImmediate\(\(\) => \{", "this.documentProcessor.addEmbeddingJob({ docId: doc.id, caseId, storagePath, filename, docType });`n                /* setImmediate(() => {"
    
    $doc = $doc -replace "console.error\(\``Failed to process document \$\{doc\.id\}\``, err\);`r`n                        this\.store\.documents\.updateOne", "console.error(`"Failed to process document`", err);`n                        this.store.documents.updateOne"

    # Quick and dirty way to replace the trailing catch closure:
    $tmp = $doc -join "`n"
    $tmp = $tmp.Replace("this.store.documents.updateOne({ id: doc.id }, { `$set: { parseStatus: `"failed`" } });`n                    });`n                });", "this.store.documents.updateOne({ id: doc.id }, { `$set: { parseStatus: `"failed`" } });`n                    });`n                }); */")
    
    Set-Content -Encoding UTF8 d:\FLOWMIND\FlowMind_MutiLLMAPP\backend\services\api-gateway\src\modules\cases\documents.service.ts $tmp
}

