# RAG 检索 QA 实验

本目录存放 **golden prompts**、**JSON Schema**、**运行脚本入口** 与 **检索快照输出**（`output/` 已 gitignore）。

## 真实链路

采集脚本只调用与线上一致的业务逻辑：

- `search_laws` / `search_cases` / `search_patents` 的 `execute`（与 `DeepAgent` 挂载的工具相同，limit **3**）
- 可选 `--with-direct`：同一 `(prompt, collection)` 再跑 `searchKnowledgeBase(..., limit 5)`，与 Gateway `rag.search` 默认 top-5 对齐

实现文件：[backend/services/agent-orchestrator/scripts/rag-qa/collect-retrieval.ts](../backend/services/agent-orchestrator/scripts/rag-qa/collect-retrieval.ts)（放在 orchestrator 包内以便 TS 解析与 `node_modules` 一致）。

## 前置条件

1. **Qdrant** 与 **LiteLLM** 已启动，且与 [backend/services/agent-orchestrator/.env](../backend/services/agent-orchestrator/.env)（或当前 shell 的 `process.env`）中的 `QDRANT_URL`、`LITELLM_PROXY_BASE_URL`、`LITELLM_MASTER_KEY` 一致。
2. 向量集合里**建议先有数据**，否则检索结果为空字符串，`rag_qa` 采集仍成功，但相关性评测没有意义。

### 只起 Qdrant + LiteLLM（专注 RAG QA）

不必拉起整栈（Mongo、Redis、网关等）。在**仓库根目录**执行，需已存在 **[deploy/.env](../deploy/.env)**（可从 `deploy/.env.example` 复制并填写 `LITELLM_MASTER_KEY`、嵌入所需的 `DASHSCOPE_API_KEY` 等；与 [deploy/docker-compose.yml](../deploy/docker-compose.yml) 一致）：

```powershell
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d qdrant litellm
```

本机映射端口：**Qdrant `6333`**、**LiteLLM `4000`**。在 **`backend/services/agent-orchestrator/.env`** 中建议使用宿主机地址，例如：

- `QDRANT_URL=http://127.0.0.1:6333`
- `LITELLM_PROXY_BASE_URL=http://127.0.0.1:4000`
- `LITELLM_MASTER_KEY` 与 `deploy/.env` 里同名变量一致

若需要一键起完整 FlowMind 栈，可用根目录 `npm run stack:up`（会起更多服务）。

## 向量数据如何入库

检索代码里使用的 Qdrant **集合名**是固定的，入库时**参数里要写全名**，与 golden 里的简称对应关系如下：

| golden / 工具里的含义 | Qdrant 集合名（ingest 第一个参数） |
|----------------------|-----------------------------------|
| `laws`               | `laws_collection`                 |
| `cases`              | `cases_collection`               |
| `patents`            | `patents_collection`             |

### 用 JSONL 批量写入（适合法规、专利、或自建的类案语料）

脚本：[backend/services/agent-orchestrator/scripts/ingest_rag.ts](../backend/services/agent-orchestrator/scripts/ingest_rag.ts)。在 **`backend/services/agent-orchestrator`** 目录下执行（与 `.env`、依赖解析一致）：

```powershell
Set-Location backend\services\agent-orchestrator
npx tsx scripts/ingest_rag.ts laws_collection C:\path\to\your\laws.jsonl
```

- 每一行是一个 JSON 对象；脚本会取 **`text`**，没有则取 **`content`**，再没有则整行 `JSON.stringify` 作为嵌入文本。
- 可选字段 **`source`**：写入 payload，默认 `Chinese-Laws`。
- 脚本会为集合创建 **1024 维、Cosine** 的向量配置（与 `dashscope/text-embedding-v3` 一致）；集合已存在时会跳过创建并继续 upsert。
- 嵌入走与线上一致的 **`getEmbedding`**（LiteLLM），请确认代理与模型可用。

**最小示例** `sample.jsonl`（一行一条，可多条）：

```json
{"text":"《劳动合同法》第四十七条：经济补偿按劳动者在本单位工作的年限，每满一年支付一个月工资的标准向劳动者支付。","source":"demo"}
```

写入专利集合示例：

```powershell
npx tsx scripts/ingest_rag.ts patents_collection C:\path\to\patents.jsonl
```

### `cases_collection` 的常见来源

- **业务链路**：通过 API 网关上传案件材料并选择向量化时，会把 chunk 写入 **`cases_collection`**（与 `ingest_rag.ts` 是另一条写入路径，但集合名相同）。
- **评测用自建语料**：同样可以用上面的 `ingest_rag.ts`，把裁判文书、摘要等做成 JSONL 后写入 **`cases_collection`**，便于本地跑通 `search_cases`。

入库后可在 Qdrant Dashboard 里看各集合 **points 数量**，或调用知识库 **`rag.health` / `api/v1/knowledge/health`**（需鉴权）确认集合非空。

## 运行（Windows）

从仓库根目录：

```powershell
.\rag_qa\tools\run-collect.ps1
```

带对照检索（direct / top-5）：

```powershell
.\rag_qa\tools\run-collect.ps1 --with-direct
```

自定义 golden 文件：

```powershell
.\rag_qa\tools\run-collect.ps1 --golden C:\path\to\cases.jsonl
```

等价手动命令：

```powershell
Set-Location backend\services\agent-orchestrator
npx tsx scripts/rag-qa/collect-retrieval.ts
```

## Golden 格式

见 [prompts/golden.jsonl](prompts/golden.jsonl)。每行 JSON：

| 字段 | 说明 |
|------|------|
| `id` | 用例唯一 id |
| `prompt` | 用户检索用语 |
| `collections` | 可选，`"laws"` \| `"cases"` \| `"patents"` 子集；省略则三个集合都跑 |
| `notes` | 可选，写入输出供人工 / judge 参考 |

## 输出

写入 `rag_qa/output/run-<ISO时间戳>.jsonl`，每行一条记录，字段与 [schemas/retrieval_record.schema.json](schemas/retrieval_record.schema.json) 一致，主要包括：`id`, `prompt`, `collection`, `mode`（`tool` \| `direct`）, `retrieval_text`, `error`, `notes`, `meta`（含 `limit`、`embedding_model`、`empty`、环境 URL 快照等）。

后续 **LLM-as-judge**：按行读取 JSONL，将 `prompt` 与 `retrieval_text`（可按 `\n\n---\n\n` 拆成伪 chunk）作为 judge 输入即可。
