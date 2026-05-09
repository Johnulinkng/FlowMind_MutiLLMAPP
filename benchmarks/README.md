# FlowMind Benchmark Framework

This benchmark framework is designed for business-scenario runs that do not require any browser operation.

Current scenarios:
- `translation`: document translation scenario
- `oa`: Office Action analysis scenario

Each scenario is implemented independently in `benchmarks/scenarios/*.mjs` so new scenarios can be added as standalone modules.

## Run

```bash
npm run benchmark
```

Quick run (reuse existing Docker stack):

```bash
npm run benchmark:no-docker
```

## Optional Args

```bash
node ./scripts/benchmark-flowmind.mjs \
  --scenarios translation,oa \
  --attachments "/abs/a.pdf,/abs/b.docx" \
  --api-base-url http://127.0.0.1:4300 \
  --identifier test@flowmind.love \
  --password Test123456 \
  --no-docker-up \
  --output ./benchmarks/results/custom-report.json
```

## Environment Variables

- `FLOWMIND_BENCH_IDENTIFIER`
- `FLOWMIND_BENCH_PASSWORD`
- `FLOWMIND_BENCH_API_BASE_URL`
- `FLOWMIND_BENCH_ATTACHMENTS` (required, comma-separated file paths when `--attachments` is not provided)
- `FLOWMIND_BENCH_STREAM_TIMEOUT_MS`
- `FLOWMIND_BENCH_HEALTH_TIMEOUT_MS`

If credentials are not passed by args/env, the runner falls back to `deploy/.env`:
- `FLOWMIND_BOOTSTRAP_ADMIN_EMAIL`
- `FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD`

## Output

Output is written to:

- `benchmarks/results/benchmark-<timestamp>.json`
- `benchmarks/results/benchmark-<timestamp>-<scenario>.rendered.md`
- `benchmarks/results/benchmark-<timestamp>-<scenario>-strategy-<option>.rendered.md` (OA strategy followups)

The report contains:
- per-scenario raw result data
- SSE event summary
- final assistant output text
- per-scenario rendered markdown artifact path: `scenarios[].artifacts.renderedMarkdownPath`
- per-strategy rendered markdown artifact paths: `scenarios[].artifacts.strategyRenderedMarkdownPaths[]`
- pass/fail summary (no scoring)
