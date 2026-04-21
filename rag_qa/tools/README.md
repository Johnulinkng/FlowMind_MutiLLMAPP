# RAG QA tools

The collector is implemented under `backend/services/agent-orchestrator/scripts/rag-qa/` so it shares the same TypeScript module resolution as the orchestrator (imports `search_*` tools and `searchKnowledgeBase` from production paths).

From the repo root on Windows you can run:

```powershell
.\rag_qa\tools\run-collect.ps1
```

Or invoke `tsx` directly:

```powershell
Set-Location backend\services\agent-orchestrator
npx tsx scripts/rag-qa/collect-retrieval.ts
```
