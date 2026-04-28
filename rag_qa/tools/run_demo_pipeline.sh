#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="$ROOT_DIR/rag_qa/output/demo"

QUERY="battery thermal management"
NUM="10"
FORCE_FALLBACK="0"
GOLDEN_SOURCE="$ROOT_DIR/rag_qa/prompts/golden.jsonl"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --query)
      QUERY="${2:-}"
      shift 2
      ;;
    --num)
      NUM="${2:-}"
      shift 2
      ;;
    --fallback)
      FORCE_FALLBACK="1"
      shift
      ;;
    --golden)
      GOLDEN_SOURCE="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown arg: $1"
      echo "Usage: $0 [--query <text>] [--num <1..100>] [--golden <path>] [--fallback]"
      exit 1
      ;;
  esac
done

if [[ "$GOLDEN_SOURCE" != /* ]]; then
  GOLDEN_SOURCE="$ROOT_DIR/$GOLDEN_SOURCE"
fi

if [[ ! -f "$GOLDEN_SOURCE" ]]; then
  echo "[demo] golden file not found: $GOLDEN_SOURCE"
  exit 1
fi

mkdir -p "$OUT_DIR"

load_env_file() {
  local file="$1"
  [[ -f "$file" ]] || return 0

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" ]] && continue
    [[ "${line:0:1}" == "#" ]] && continue
    [[ "$line" != *=* ]] && continue

    local key="${line%%=*}"
    local value="${line#*=}"

    if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      export "$key=$value"
    fi
  done < "$file"
}

load_env_file "$ROOT_DIR/deploy/.env"
load_env_file "$ROOT_DIR/backend/services/agent-orchestrator/.env"

export QDRANT_URL="${QDRANT_URL:-http://127.0.0.1:6333}"
export LITELLM_PROXY_BASE_URL="${LITELLM_PROXY_BASE_URL:-http://127.0.0.1:4000}"
export LITELLM_MASTER_KEY="${LITELLM_MASTER_KEY:-}"

if [[ -z "${LITELLM_MASTER_KEY}" ]]; then
  echo "[demo] Missing LITELLM_MASTER_KEY"
  exit 1
fi

echo "[demo] query=$QUERY"
echo "[demo] qdrant=$QDRANT_URL"
echo "[demo] litellm=$LITELLM_PROXY_BASE_URL"
echo "[demo] golden_source=$GOLDEN_SOURCE"

preflight_1536() {
  node <<'NODE'
const qdrantUrl = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const collection = "patents_collection";

function readVectorSize(vectors) {
  if (!vectors) return null;
  if (typeof vectors.size === "number") return vectors.size;
  if (typeof vectors === "object") {
    const values = Object.values(vectors);
    if (values.length > 0 && values[0] && typeof values[0].size === "number") {
      return values[0].size;
    }
  }
  return null;
}

async function req(url, init) {
  const r = await fetch(url, init);
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { ok: r.ok, status: r.status, text, json };
}

async function createCollection() {
  const body = {
    vectors: { size: 1536, distance: "Cosine" }
  };
  const created = await req(`${qdrantUrl}/collections/${collection}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!created.ok) {
    throw new Error(`Failed to create collection: ${created.status} ${created.text}`);
  }
}

async function main() {
  const info = await req(`${qdrantUrl}/collections/${collection}`);

  if (info.status === 404) {
    console.log("[demo] patents_collection missing -> creating (1536)");
    await createCollection();
    return;
  }

  if (!info.ok) {
    throw new Error(`Failed to inspect collection: ${info.status} ${info.text}`);
  }

  const vectors = info.json?.result?.config?.params?.vectors;
  const dim = readVectorSize(vectors);

  if (dim !== 1536) {
    console.log(`[demo] patents_collection dim=${dim} (expected 1536) -> recreating`);
    const dropped = await req(`${qdrantUrl}/collections/${collection}`, { method: "DELETE" });
    if (!dropped.ok) {
      throw new Error(`Failed to drop collection: ${dropped.status} ${dropped.text}`);
    }
    await createCollection();
    return;
  }

  console.log("[demo] patents_collection dim=1536 OK");
}

main().catch((e) => {
  console.error("[demo] preflight error:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
NODE
}

count_points() {
  node <<'NODE'
const qdrantUrl = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const collection = "patents_collection";

async function main() {
  const res = await fetch(`${qdrantUrl}/collections/${collection}/points/count`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ exact: true }),
  });

  if (!res.ok) {
    console.log("-1");
    return;
  }

  const data = await res.json();
  const count = data?.result?.count;
  console.log(typeof count === "number" ? String(count) : "-1");
}

main().catch(() => console.log("-1"));
NODE
}

run_agent_tsx() {
  (
    cd "$ROOT_DIR/backend/services/agent-orchestrator"
    npx tsx "$@"
  )
}

preflight_1536
BEFORE_COUNT="$(count_points)"
echo "[demo] patents_collection count(before)=$BEFORE_COUNT"

STAMP="$(date +"%Y%m%dT%H%M%S")"
RAW_PATH="$OUT_DIR/google_patents_raw_${STAMP}.json"
INGEST_PATH="$OUT_DIR/google_patents_ingest_${STAMP}.jsonl"

USE_FALLBACK="$FORCE_FALLBACK"
if [[ "$USE_FALLBACK" == "1" ]]; then
  echo "[demo] fallback mode enabled -> use local sample"
  RAW_PATH="$ROOT_DIR/rag_qa/fixtures/lens-sample-patent-bulk.jsonl"
  if [[ ! -f "$RAW_PATH" ]]; then
    echo "[demo] fallback sample missing: $RAW_PATH"
    exit 1
  fi
else
  if [[ -z "${SERPAPI_API_KEY:-}" ]]; then
    echo "[demo] SERPAPI_API_KEY missing. Set it in deploy/.env or export it in shell."
    echo "[demo] If you intentionally want local sample, run with --fallback."
    exit 1
  fi

  echo "[demo] fetching patents from SerpAPI"
  run_agent_tsx "$ROOT_DIR/rag_qa/tools/fetch_google_patents_demo.ts" --query "$QUERY" --num "$NUM" --output "$RAW_PATH"
  echo "[demo] SerpAPI fetch succeeded"
fi

run_agent_tsx "$ROOT_DIR/rag_qa/tools/build_google_patents_ingest_jsonl.ts" --input "$RAW_PATH" --output "$INGEST_PATH" --query "$QUERY"

run_agent_tsx scripts/ingest_rag.ts patents_collection "$INGEST_PATH"

AFTER_COUNT="$(count_points)"
echo "[demo] patents_collection count(after)=$AFTER_COUNT"

PATENTS_GOLDEN="$OUT_DIR/patents_only_golden_${STAMP}.jsonl"
export ROOT_DIR
export PATENTS_GOLDEN
export GOLDEN_SOURCE
node <<'NODE'
const fs = require("fs");
const path = require("path");

const outPath = process.env.PATENTS_GOLDEN;
const src = process.env.GOLDEN_SOURCE;

const lines = fs.readFileSync(src, "utf-8").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
const rows = [];
for (const line of lines) {
  let row;
  try { row = JSON.parse(line); } catch { continue; }
  if (!row || !row.id || !row.prompt) continue;
  rows.push({
    id: row.id,
    prompt: row.prompt,
    collections: ["patents"],
    notes: row.notes || null,
  });
}
fs.writeFileSync(outPath, rows.map(r => JSON.stringify(r)).join("\n") + "\n", "utf-8");
console.log(`[demo] patents-only golden generated: ${outPath} (${rows.length} rows)`);
NODE

run_agent_tsx scripts/rag-qa/collect-retrieval.ts --golden "$PATENTS_GOLDEN" --with-direct

LATEST_RUN="$(ls -t "$ROOT_DIR/rag_qa/output"/run-*.jsonl 2>/dev/null | head -n1 || true)"
if [[ -n "$LATEST_RUN" && -f "$LATEST_RUN" ]]; then
  export LATEST_RUN
  node <<'NODE'
const fs = require("fs");
const runFile = process.env.LATEST_RUN;
const lines = fs.readFileSync(runFile, "utf-8").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
let total = 0;
let patents = 0;
let errors = 0;
let empty = 0;
for (const line of lines) {
  let row;
  try { row = JSON.parse(line); } catch { continue; }
  total += 1;
  if (row.collection === "patents") {
    patents += 1;
    if (row.error) errors += 1;
    if (row?.meta?.empty) empty += 1;
  }
}
console.log(`[demo] latest_run=${runFile}`);
console.log(`[demo] summary total=${total} patents=${patents} patents_errors=${errors} patents_empty=${empty}`);
NODE
else
  echo "[demo] No run-*.jsonl found in rag_qa/output"
fi

echo "[demo] pipeline completed"
