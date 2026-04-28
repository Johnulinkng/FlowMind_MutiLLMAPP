# RAG QA tools

The collector is implemented under `backend/services/agent-orchestrator/scripts/rag-qa/` so it shares the same TypeScript module resolution as the orchestrator (imports `search_*` tools and `searchKnowledgeBase` from production paths).

## macOS (recommended)

From repo root:

```bash
cd /Users/ziwenchen/FlowMind_MutiLLMAPP
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d qdrant litellm
bash rag_qa/tools/run_demo_pipeline.sh \
  --query "battery thermal management" \
  --num 10 \
  --golden rag_qa/prompts/golden_patents_retrieval_demo.jsonl
```

Use a specific golden file (recommended for patent-only retrieval validation):

```bash
bash rag_qa/tools/run_demo_pipeline.sh \
  --query "battery thermal management" \
  --num 10 \
  --golden rag_qa/prompts/golden_patents_retrieval_demo.jsonl
```

By default, the pipeline is strict: missing `SERPAPI_API_KEY` or failed fetch will stop with error (no implicit fallback).

If you intentionally want local sample fallback, pass `--fallback` explicitly:

```bash
bash rag_qa/tools/run_demo_pipeline.sh --query "battery thermal management" --fallback
```

## Windows (optional)

From the repo root on Windows you can run:

```powershell
.\rag_qa\tools\run-collect.ps1
```

Or invoke `tsx` directly:

```powershell
Set-Location backend\services\agent-orchestrator
npx tsx scripts/rag-qa/collect-retrieval.ts
```

## Google Patents demo pipeline (temporary)

Scripts added for demo-only closed loop in `rag_qa`:

- `fetch_google_patents_demo.ts`
  - Input: `--query`
  - Source: SerpAPI `engine=google_patents`
  - Output: raw JSON snapshot
- `build_google_patents_ingest_jsonl.ts`
  - Input: raw JSON (or fallback JSONL)
  - Output: ingest-ready JSONL (`id`, `text`, `source`, `metadata`)
- `dump_google_patents_raw.ts`
  - Input: `--query`
  - Output: full raw JSON response from SerpAPI (no field filtering / no truncation)
- `run_demo_pipeline.sh`
  - End-to-end: fetch -> normalize -> ingest -> golden retrieval verification
  - Includes `patents_collection` preflight with enforced vector dim `1536`

Run from repo root:

```bash
bash rag_qa/tools/run_demo_pipeline.sh --query "battery thermal management" --num 10
```

Default behavior is strict (no implicit fallback). Use fallback mode only when explicitly requested:

```bash
bash rag_qa/tools/run_demo_pipeline.sh --query "battery thermal management" --fallback
```
