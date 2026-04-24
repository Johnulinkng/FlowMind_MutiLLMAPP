# RAG 检索 QA（macOS/Linux）

本目录用于做检索链路验证：

- 向量入库（ingest）
- 召回采集（tool/direct）
- 输出快照（`rag_qa/output/*.jsonl`）

## 快速开始

在仓库根目录执行：

```bash
cd /Users/ziwenchen/FlowMind_MutiLLMAPP

# 1) 启动最小依赖
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d qdrant litellm

# 2) 注入环境变量
set -a; source deploy/.env; set +a
export QDRANT_URL=http://127.0.0.1:6333
export LITELLM_PROXY_BASE_URL=http://127.0.0.1:4000
```

## 1) Ingest（JSONL 入库）

脚本：
[ingest_rag.ts](../backend/services/agent-orchestrator/scripts/ingest_rag.ts)

执行：

```bash
cd backend/services/agent-orchestrator
npx tsx scripts/ingest_rag.ts cases_collection /path/to/your/cases.jsonl
```
三个集合：laws_collection / cases_collection / patents_collection

说明：

- 输入必须是 JSONL（每行一个 JSON 对象）
- embedding 文本字段优先级：`text` -> `content` -> `JSON.stringify(整行对象)`
- 当前默认 embedding 模型：`openai-embedding`
- 当前集合向量维度：`1536`（Cosine）

最小样例：

```json
{"text":"PID=12345\n经审理查明...","source":"LeCaRDv2"}
```

入库后检查点数：

```bash
curl -sS -X POST "http://127.0.0.1:6333/collections/<XXXX_collection>/points/count" \
  -H "Content-Type: application/json" \
  -d '{"exact":true}'
```

## 2) 召回采集（RAG QA）

脚本：
[collect-retrieval.ts](../backend/services/agent-orchestrator/scripts/rag-qa/collect-retrieval.ts)

执行（只跑 tool，top-3）：

```bash
cd backend/services/agent-orchestrator
npx tsx scripts/rag-qa/collect-retrieval.ts --golden ../../rag_qa/prompts/golden.jsonl
```

执行（同时跑 direct，top-5）：

```bash
cd backend/services/agent-orchestrator
npx tsx scripts/rag-qa/collect-retrieval.ts --golden ../../rag_qa/prompts/golden.jsonl --with-direct
```

说明：

- `tool`：走 `search_laws/search_cases/search_patents` 工具链，limit=3
- `direct`：直接调用 `searchKnowledgeBase`，limit=5
- 使用 `--with-direct` 时，每个 query 会写两行（`tool` + `direct`）

## 3) Golden 文件格式

参考：
[golden.jsonl](prompts/golden.jsonl)

每行示例：

```json
{"id":"q001","prompt":"交通肇事罪量刑相关案例","collections":["cases"],"notes":"LeCaRDv2"}
```

字段：

- `id`：用例唯一 ID
- `prompt`：检索输入
- `collections`：可选，`laws|cases|patents` 子集；省略则三集合都跑
- `notes`：可选备注

## 4) 输出说明

输出路径：`rag_qa/output/run-<timestamp>.jsonl`

主要字段：

- `id`, `prompt`, `collection`, `mode`
- `retrieval_text`
- `error`
- `meta.empty`, `meta.limit`, `meta.embedding_model`

快速看结果：

- `error` 是否为空
- `meta.empty` 比例
- `tool` vs `direct` 的差异

## 常见问题

1. `expected dim: 1536, got 1024`（或反过来）
- embedding 维度和集合维度不一致。需统一模型与集合维度后重建集合。

2. `No connected db` / `401`
- 检查 `LITELLM_MASTER_KEY`、`QDRANT_URL`、`LITELLM_PROXY_BASE_URL`。

3. 50 个 query 输出 100 行
- 你使用了 `--with-direct`，每个 query 会写 `tool` + `direct` 两条记录。
