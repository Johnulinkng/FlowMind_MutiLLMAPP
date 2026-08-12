# FlowMind Frontend API Contract (frontend.md)

This document is the **single source of truth** for all frontend-backend interactions.
Update this file every time a backend endpoint or SSE event is added or modified.

---

## 1. Architecture Overview

### System Ports

| Service | Port | Protocol | Description |
|---------|------|----------|-------------|
| **api-gateway** | 4300 | HTTP | Main public API gateway (NestJS + Fastify) |
| **agent-orchestrator** | 4501 | TCP | Internal microservice for AI agent orchestration (NestJS) |
| **litellm-proxy** | 4000 | HTTP | LiteLLM proxy for unified LLM API access |
| **qdrant** | 6333 | HTTP | Vector database for RAG knowledge base |
| **mongodb** | 27017 | MongoDB | Primary database for users, cases, sessions, documents |
| **frontend (Next.js)** | 3000 | HTTP | Development server (configurable) |

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Browser (Frontend)                       │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────────────┐   │
│  │ LoginScreen │  │ Workbench    │  │ Knowledge/Terminology│   │
│  └─────────────┘  └──────────────┘  └──────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼ HTTP/HTTPS (port 3000 → 4300)
┌─────────────────────────────────────────────────────────────────┐
│                    Next.js BFF Proxy Layer                       │
│              /api/[...path]/route.ts (reverse proxy)             │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼ HTTP (port 4300)
┌─────────────────────────────────────────────────────────────────┐
│                     api-gateway (NestJS)                         │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────────┐   │
│  │ Auth     │ │ Cases    │ │ Knowledge│ │ Terminology      │   │
│  │ Module   │ │ Module   │ │ Module   │ │ Module           │   │
│  └──────────┘ └──────────┘ └──────────┘ └──────────────────┘   │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────────┐   │
│  │ Chat     │ │ Dashboard│ │ Catalog  │ │ Health           │   │
│  │ Module   │ │ Module   │ │ Module   │ │ Module           │   │
│  └──────────┘ └──────────┘ └──────────┘ └──────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              │
            ┌─────────────────┼─────────────────┐
            ▼ TCP (4501)      │                 ▼ HTTP
┌────────────────────────┐    │    ┌──────────────────────────┐
│ agent-orchestrator     │    │    │ External Services        │
│ (NestJS Microservice)  │    │    │ - LiteLLM (port 4000)    │
│  - Legal Agent Stream  │    │    │ - Qdrant (port 6333)     │
│  - RAG Search          │    │    │ - Gemini API             │
│  - Tool Execution      │    │    │ - LiteLLM Embeddings     │
└────────────────────────┘    │    └──────────────────────────┘
                              │
                              ▼ MongoDB (port 27017)
                    ┌─────────────────────┐
                    │ Collections:        │
                    │ - users             │
                    │ - cases             │
                    │ - sessions          │
                    │ - messages          │
                    │ - documents         │
                    │ - oa_opinions       │
                    │ - translations      │
                    │ - terms             │
                    │ - usage_logs        │
                    └─────────────────────┘
```

---

## 2. Authentication API

All authenticated endpoints require a session cookie `flowmind_session` (JWT, HttpOnly).
The cookie is set automatically on successful login.

### POST /api/auth/register

Create a new user account.

```typescript
// Request
POST /api/auth/register
Content-Type: application/json

{
  "displayName": "张律师",           // Required: User display name
  "identifier": "lawyer@example.com", // Required: Email or China phone (1xxxxxxxxxx)
  "password": "securePassword123",    // Required: Min 8 characters
  "orgId": "org_abc123"               // Optional: Organization/tenant ID (default: "default")
}

// Response 200
{ "ok": true, "message": "Registration completed." }

// Response 400 (validation error)
{ "statusCode": 400, "message": "Display name is required." }

// Response 403 (registration disabled)
{ "statusCode": 403, "message": "Registration is disabled." }

// Response 409 (duplicate)
{ "statusCode": 409, "message": "That email address or phone number already exists." }
```

### POST /api/auth/login

Authenticate and receive session cookie.

```typescript
// Request
POST /api/auth/login
Content-Type: application/json

{
  "identifier": "lawyer@example.com", // Email or phone
  "password": "securePassword123"
}

// Response 200 (sets flowmind_session cookie)
{
  "ok": true,
  "user": {
    "id": "user_abc123def456",
    "displayName": "张律师",
    "email": "lawyer@example.com",
    "phone": "",
    "role": "user",           // "admin" | "lawyer" | "user" | "viewer"
    "orgId": "default",
    "createdAt": "2024-01-15T10:30:00.000Z",
    "lastLoginAt": "2024-03-20T14:22:00.000Z"
  }
}

// Response 401
{ "statusCode": 401, "message": "Invalid account or password." }
```

### POST /api/auth/logout

Clear session cookie.

```typescript
// Response 200
{ "ok": true }
```

### GET /api/session

Get current session info (check if logged in).

```typescript
// Response 200 (logged in)
{
  "user": { /* UserProfile object */ },
  "storageMode": "mongodb"
}

// Response 200 (not logged in)
{
  "user": null,
  "storageMode": "mongodb"
}
```

---

## 3. Legal Agent SSE Endpoint (Core AI Chat)

### Task-first endpoints
```
POST /api/v1/legal/tasks
GET /api/v1/legal/tasks/:taskId/events
```

New translation and OA work must first create a durable task. `POST /api/v1/legal/tasks` requires an `Idempotency-Key` header and accepts `{ query, sessionId?, caseId? }`. Reusing the same key with the same payload returns the existing task; reusing it with different content returns `409`. Creation schedules execution in the api-gateway's Mongo-backed workflow worker immediately; opening SSE is not required to start the task. The returned task survives page navigation, refresh, SSE disconnects, and api-gateway process replacement because status, leases, execution fencing ids, stages, VFS checkpoints, audit data, and replayable events are persisted in MongoDB. A resumed translation reuses checkpoints belonging to that same task rather than generating a second copy; a newly created translation task discards translation artifacts from earlier tasks and starts a fresh source/translation run. The worker polls queued/retryable tasks and recovers expired leases after an interrupted process.

`GET /api/v1/legal/tasks/:taskId/events` is the SSE execution/reconnect endpoint. A disconnected browser only detaches its transport; it does not cancel the task. Reconnect with the same task id to replay persisted events and attach to an active worker. Every attached subscriber finishes with a persisted lifecycle envelope: `task_snapshot(status=<final-or-retryable>)` followed by `done(taskStatus=<same status>)`, even when an earlier model-level `done` arrived while the task was still `running` or the subscriber connected during the replay/listener hand-off. Expired execution leases become `retryable`. When one execution attempt fails validation but the durable task can continue, the stream emits `task_snapshot(status=retryable)`, `task_retrying`, and `done(taskStatus=retryable)`; `done` closes only that transport and the client must reconnect to the same task id without clearing Canvas checkpoints. Explicit retry and cancellation use `POST /api/v1/legal/tasks/:taskId/retry` and `POST /api/v1/legal/tasks/:taskId/cancel`.

A durable execution attempt must not persist an assistant completion, final Canvas message, successful usage row, or memory update until terminal validation succeeds. Retry checkpoints remain internal and resumable, but they must never be replayed as a completed answer.

The legacy `GET /api/v1/legal/stream?q=...` entry remains for compatibility, but the workbench must use the task-first flow.

### Query Parameters

| Parameter | Required | Description |
|-----------|----------|-------------|
| `q` | Yes | URL-encoded user query text |
| `sessionId` | No | Existing session ID to continue conversation |
| `caseId` | No | Case ID to associate with (auto-creates if missing) |

### Headers required
```
Cookie: flowmind_session=<jwt>
Accept: text/event-stream
```

### Response Headers
```
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
X-Thread-Id: thread_<uuid>      // For future cancellation
X-Session-Id: session_<uuid>    // The session ID (new or existing)
```

### Special Feature: Document Attachment

Users can reference uploaded documents in their query using the `storage://` URI scheme:

```
q=请帮我分析这份审查意见 storage://case_abc123/doc_xyz789
```

The backend will:
1. Parse `storage://` URIs from the query
2. Fetch document content via Gemini File API (if available) or fallback text extraction
3. Inject document context into the AI prompt

### Lifecycle

```
Client POSTs /api/v1/legal/tasks with Idempotency-Key
            │
            ▼
Client opens GET /api/v1/legal/tasks/:taskId/events
            │
            ▼
[session_created]                 ← Only if sessionId was not provided
[agent_status] supervisor start   ← "Analyzing intent..."
[tool_execution] search_laws running
[tool_execution] search_laws success
[vfs_update]  facts.txt updated   ← SourcesPanel refreshes here
[tool_execution] write_file running
[vfs_update]  draft.txt updated   ← DraftPanel refreshes here
[reply_chunk] ...                 ← Streaming text response
[reply_chunk] ...
[content_chunk] ...               ← DraftPanel typewriter output (if formal doc)
[done]                            ← close EventSource / abort fetch
```

Task statuses are `queued | running | awaiting_input | retryable | success | degraded | failed | review_required | cancelled`. `done` closes only the current SSE response; UI completion comes from the persisted task status. `degraded` must display limitations, and `review_required` must display “待律师复核”, never “完成”. For translation terminology preflight, `awaiting_input` carries persisted candidates. The client confirms edited candidates through `POST /api/v1/legal/tasks/:taskId/terminology` and reconnects to the same task. Large-source and multi-document translations skip the blocking terminology candidate dialog and continue with the user's existing glossary; the persisted terminology stage reports the skip reason. An unconfirmed terminology task expires to `review_required`, not an infinite waiting state. Explicit cancellation detaches the UI, signals the orchestrator to stop later calls, releases the lease, and uses execution-id fencing to reject late messages, artifacts, and usage records.

---

## 4. SSE Event Payload Spec

All events have the shape `{ "type": string, "data": object }`.
Switch on `type` to route each event to the correct UI component.

Persistent task streams additionally emit `task_snapshot`, `task_stage`, `task_checkpoint`, `task_retrying`, `workflow_stage`, `task_outcome`, `terminology_preflight`, `translation_prompt_audit`, and `runtime_audit`. `workflow_stage.status` is `running | success | degraded | failed | review_required | cancelled`; cancelled tasks must also close any running child stage as `cancelled`, and clients must not infer success from a content chunk. Long translation tasks persist `heartbeatAt` plus the latest `{ done, total, percent }` detail on their `ocr` and `translation` stages. OCR heartbeat counts pages, translation heartbeat counts aligned segments, and the fast path records `qa` as `success` with `{ skipped: true, reason: "disabled_for_translation_fast_path" }` rather than implying that QA ran. `task_retrying` means the durable task is continuing under the same `taskId`; preserve Canvas/VFS checkpoints, discard any unvalidated completion prose, keep the execution trace visible, and reconnect. `task_checkpoint` and `translation_prompt_audit` are diagnostic/audit events, not user-facing text; the initial per-batch translation audit includes the resolved `targetLanguage` so omitted-language direction can be verified on the serving path. `runtime_audit` is persisted for diagnostics but must not expose model/provider internals in ordinary user-facing copy.

### A. `session_created`
Emitted when a new session is auto-created (only if `sessionId` was not provided).

```typescript
type SessionCreatedEvent = {
  type: "session_created";
  data: {
    sessionId: string;  // e.g., "session_abc123def456"
  };
};
```

### B. `agent_status`
Drives the ChatPanel step tracker and the overall `agentStatus` state.

```typescript
type AgentStatusEvent = {
  type: "agent_status";
  data: {
    agent: "supervisor" | "researcher" | "drafter" | "assistant" | "error" | "system";
    status: "start" | "done" | "error";
    message: string;   // human-readable description
    ts: number;        // Unix ms timestamp
  };
};
```

| `agent` | `status` | UI action |
|---|---|---|
| `supervisor` | `start` | Show "Analyzing intent..." spinner |
| `supervisor` | `done` | Mark analysis complete |
| `researcher` | `start` | Show "Searching knowledge base..." |
| `researcher` | `done` | Mark research complete, SourcesPanel ready |
| `drafter` | `start` | Show "Drafting response..." |
| `drafter` | `done` | Mark drafting complete |
| `assistant` | `start` | Unified agent mode active |
| `system` | `error` | Show error banner with `message` |
| `error` | `error` | Show error banner with `message` |

### C. `tool_execution`
Shows individual tool calls in the collapsible ToolTracker component.

```typescript
type ToolExecutionEvent = {
  type: "tool_execution";
  data: {
    tool_name: "search_laws" | "search_cases" | "search_patents" |
               "write_file" | "read_file" | "ls" | "write_todos" |
               "generate_oa_reply" | "translate_document";
    status: "running" | "success" | "error";
    query?: string;      // the search query or file path
    latency_ms?: number; // set on success/error
    ts: number;
  };
};
```

**Available Tools:**

| Tool Name | Description |
|-----------|-------------|
| `search_laws` | Search laws_collection for statutes and articles |
| `search_cases` | Search cases_collection for judicial precedents |
| `search_patents` | Search patents_collection for prior arts |
| `write_file` | Write content to VFS (triggers `vfs_update`) |
| `read_file` | Read from VFS or `storage://` document URIs |
| `ls` | List files in VFS |
| `write_todos` | Update task list in todos.txt |
| `propose_oa_strategies` | Emit interactive Patent OA strategy cards via `oa_options` |
| `draft_oa_reply` | Generate staged Patent OA response drafts and canvas artifacts |
| `translate_document` | Translate document with terminology glossary |

### Translation Events

`document_parse_mode` is emitted after LLM intent classification and before document hydration starts. Translation requests use `parseMode: "exact"` as the user-facing intent. A generic request such as `请你帮我翻译一下这个文件` must classify as translation with `targetLanguage: null`; the translation stage then resolves the direction from the extracted source (`zh` source → `en`, otherwise → `zh`). The classifier must not guess a target language from the request language, filename, UI copy, prior turns, or the requested aligned format. A direct translation request is a fresh explicit intent and overrides stale OA session state; only genuinely elliptical follow-ups may inherit an active OA intent. Patent OA requests may report `intent: "patent_oa_strategy"` for strategy-card selection or `intent: "patent_oa_draft"` for formal OA drafting; render strategy buttons from the later `oa_options` event and open OA drafting canvas from `canvas_intent: "oa_drafting"`. For attached Word documents, the gateway pre-warms `ensureDocumentText(..., parseMode: "exact")` through native Word body extraction plus OCR of eligible embedded graphic objects. Exact Word extraction maps document-defined patent styles (`Spec Title`, `Spec Heading`, `Claims Heading`, and `Abstract Title`) to heading metadata before segmentation; titles and section headings must not be inferred from wording alone. Exact PDF extraction is adaptive: it first runs deterministic `pdftotext -layout` preflight for every page. Mixed PDFs keep native text for searchable content and OCR only empty/low-quality pages, while independently running structured Gemini layout OCR across every page; scan-heavy PDFs (80% or more pages without a usable text layer) reuse the same structured page layout as their text source. Each layout page preserves normalized block coordinates, reading order, rotation, block kind, case-sensitive text, emphasis/alignment/font-scale hints, and whether the region is translatable. Every visible table cell is a separate `table` block with `tableCell.tableId`, zero-based row/column coordinates, and row/column spans; the renderer and exporter group those cells back into one editable table instead of flattening them into prose. Figures, barcodes, and formulas remain visual regions, while text inside a figure uses a separate translatable `figure_text` block. Headers and footers are split into live text blocks: meaningful natural-language text remains translatable, while page numbers, dates, filing codes, identifiers, logos, and symbols remain unchanged. Layout extraction defaults to one page per request with at most four concurrent requests because multi-page patent responses can exceed reliable structured-output limits. Results are mapped back to canonical page IDs and page markers; pages omitted or returned empty enter a two-worker focused recovery pass. `MAX_TOKENS` is not retried with the same whole-page request: the page is rendered once, split at low-ink horizontal rows into four smaller bands, recovered with bounded parallelism, and each block is mapped back to canonical page coordinates. A structured layout failure after recovery blocks exact translation rather than silently flattening the affected page. Exact text, archived chunks, and `<storagePath>.exact.layout.json` are durable hand-off artifacts, not a cross-task translation shortcut. Every newly created translation task deletes those exact artifacts and queues the full OCR path once before reading the source, even when raw-file content deduplication finds the same upload; reattaching the same durable task keeps its marker and segment checkpoints so a disconnect does not trigger another OCR or translation run. Progress records and logs expose completed/total pages, recovery progress, page or batch latency, and the selected strategy; the extraction audit records `nativeTextInputIds`, `ocrInputIds`, `ocrRequestCount`, `layoutOcrRequestCount`, `layoutInputIds`, `layoutInputDurationMs`, `inputDurationMs`, and total `elapsedMs`. Rebuilding exact text deletes the archived exact cache and chunks before queueing this full path. The extraction persists an object-level `extractionAuditByMode.exact`; besides input/completed/skipped/failed IDs it records `ocrRequestCount`, `ocrInputBytes`, and `deduplicatedInputCount`, so object count is never confused with provider request count or billable input. Gemini OCR uses deterministic temperature; each request log records prompt, candidate, thought, and total token counts. Do not force provider thinking off for figure OCR: the no-thinking A/B path fragmented figure layouts into more downstream segments, so layout fidelity takes precedence over a negligible per-document token saving. A failed, unsupported, or configured-limit-excluded eligible graphic blocks exact translation with `OFFICE_GRAPHIC_OCR_INCOMPLETE` and its `graphic-object-N` IDs. Exact PDF extraction follows the same rule: any page still failed after recovery blocks translation instead of leaving a hidden `[PAGE_OCR_FAILED]` hole. A non-retryable provider response opens the object/page scheduler circuit breaker, and every unattempted input is included in that failure report. Translation never downgrades an exact source to the lightweight/default cache. Dashboard billing summaries keep internal `flowmind/agent-orchestrator` rows for request counts and latency but zero their tokens and cost because those historical estimates may include durable Base64 artifacts; actual provider calls remain independently billable. If the first LLM pass classifies the message as `other`, the backend runs a short LLM review pass before blocking translation so pasted-text requests like "translate the following paragraph" still reach the canvas path. For attachment turns, the gateway sends the clean user request plus current attachment filenames to the classifier; the LLM still makes the intent decision.

Patent OA attachment coverage is fail-closed. Parse-failure descriptions belong only in `oaCoverageManifest.failures` and must never be inserted into `inlineDocumentBlocks` or `oaDocumentContextText` as if they were source evidence. When `oaCoverageManifest.status === "failed"` or `readableDocumentCount === 0`, the gateway emits `workflow_stage(stage="oa_file_read", status="failed")`, an `agent_status` error with `code: "OA_FILE_COVERAGE_FAILED"`, and terminal `done`; it must not call the OA strategy or drafting model and must not emit `oa_options` or a canvas. A degraded manifest may continue from its readable documents, but the reply must disclose incomplete coverage and the task outcome is `review_required`. For lightweight/default PDF extraction, whole-document inline OCR has a 180-second deadline. The legal-vision fallback retries each rendered page independently and preserves readable pages with explicit `[PAGE_OCR_FAILED]` markers for pages that remain unavailable; the OA evidence index converts those markers into degraded coverage instead of discarding the whole document. Fallback has a five-minute document budget and opens its provider circuit after two transport failures before the first readable page, so an unavailable model cannot turn a multi-page OA into hours of sequential timeouts. If every page is unreadable, the document remains failed.

```typescript
type DocumentParseModeEvent = {
  type: "document_parse_mode";
  data: {
    parseMode: "default" | "exact";
    intent: "translation" | "patent_oa_strategy" | "patent_oa_draft" | "canvas_paragraph_revision" | "other";
    sourceScope?: "attached_files" | "inline_text" | "none";
    sourceParseModeByDocId?: Record<string, "default" | "exact">;
  };
};
```

`parseMode` is business-scoped: only `intent: "translation"` may emit `"exact"` and enter per-page structural OCR. Patent OA strategy/drafting, paragraph revision, ordinary chat, and every other non-translation intent emit `"default"` and use the fast content-extraction/file-API path. Page or section evidence lookup must preserve the routed mode and must not promote an OA request to exact structural OCR.

Translation fast path emits `canvas_intent: "translation"`, initial authoritative `vfs_update` checkpoints, `segment_parsed`, repeated `segment_translated` / `translation_progress`, RFC 6902 `vfs_patch` deltas for `draft_segments.json`, final authoritative snapshots, `draft_snapshot`, then `done`. A patch contains `{ path, baseRevision, revision, operations }`; clients apply it only when `baseRevision` matches the current revision for that path. Reconnect always replays a materialized full checkpoint, never an orphan patch. The gateway persists at most one materialized patch checkpoint per path every three seconds and force-flushes the terminal state. Before success it must also emit `translation_reconciliation` and persist `translation_reconciliation.json`, comparing the complete source/expected/planned/output segment ID sets; missing, unexpected, or duplicate IDs fail the translation instead of allowing a partial draft to appear complete. If exact source extraction fails before segment IDs can be created, the gateway must still emit and persist the same report with `phase: "source_extraction"`, `sourceSegmentCountKnown: false`, `unresolvedExtractionInputIds`, `skippedByExtractionPolicyInputIds`, and the per-document extraction audit. The canvas must label this as “源文提取未完成”, not display a misleading `0/0` success. Successful translation reports also carry the source extraction audits so policy-skipped graphic/page inputs remain visible next to the final segment reconciliation. When a translation request includes current attachments, the gateway prepares the requested parse cache but does not inline long attachment text into the agent prompt; after the LLM classifies the request as translation, a non-empty current-turn upload list is authoritative for `sourceScope`, so a mistaken `inline_text` or `none` classification cannot strip the document IDs needed for layout and media hand-off. The agent fetches the full source through `/api/v1/internal/documents/:docId/text?parseMode=<mode>` using `attachmentDocIds` and `translationSourceParseModeByDocId`, then passes that exact text directly into `translate_document` instead of waiting for cross-process `source.txt` visibility. This prevents both `MAX_INLINE_DOCUMENT_CHARS` truncation and the former 8-second VFS hand-off race. A translation tool error fails the execution attempt and enters durable retry; it must not fall through to a model-generated substitute Canvas. Hydrated historical documents remain available for OA/legal reasoning context and must not be folded into the translation source. If the user directly pastes text and asks for translation without attachments, the agent extracts the pasted source text and translates it through the same segmented pipeline. When LLM intent classification selects translation but no readable source reaches this step, the Agent emits a short LLM-generated upload/paste prompt and completes normally; it must not mark the task as an internal error.

Translation prompt audits have a `phase: "completed"` record for each actual provider response, including resolved model, provider token usage, and the provider-reported LiteLLM cost when available. Usage accounting aggregates those measured translation responses separately. Durable Canvas files are stored in the independent `canvas_payloads` collection; assistant messages contain only a compact `__VFS_REF__:<payloadId>` marker. Legacy inline `__VFS_FILES__` messages are migrated lazily when history is read. Neither inline legacy payloads nor compact VFS references count as generated model tokens.

For multi-file translation, the backend also emits `translation_manifest.json` plus per-file VFS paths under `translations/<docId>/source.txt`, `translations/<docId>/draft.txt`, `translations/<docId>/segments.json`, `translations/<docId>/draft_segments.json`, and `translations/<docId>/translation_reconciliation.json`. The frontend should create one named translation canvas entry per manifest document, using the file title for the chat button label. When `segments.json` entries include `pageNumber`, the translation canvas should render the existing page-break card at the matching source and target segment positions.

### D. `vfs_update`
Fires whenever an agent writes a file to the Virtual Filesystem.
Use this to refresh panel contents in real-time **without polling**.

```typescript
type VfsUpdateEvent = {
  type: "vfs_update";
  data: {
    path: "facts.txt" | "draft.txt" | "todos.txt" | string;
    content: string;   // full current file content
    ts: number;
  };
};
```

| `path` | UI target |
|---|---|
| `facts.txt` | Sources/Reference tab - render as structured law/case citations |
| `source.txt` | Source/Reference tab - original uploaded document text for translation and OA review |
| `draft.txt` | DraftPanel/ArtifactsPanel - render as formatted legal text |
| `canvas_artifacts.json` | Structured canvas artifacts. For progressive OA drafting, artifacts may include `status: "pending" | "streaming" | "complete"` and `progressLabel`; the frontend may show a central progress state for empty streaming artifacts, but must not render an empty `oa_claims` tab unless actual claim amendment content exists. |
| `opinion_response.txt` | OA canvas tab - 意见陈述书 |
| `claims_amendment.txt` | OA canvas tab - 权利要求修改稿 |
| `draft_segments.json` | Translation canvas - persisted segment alignment metadata |
| `translation_manifest.json` | Multi-file translation manifest. Each document points to its own `translations/<docId>/...` source/draft paths. |
| `translation_layout.json` | Page/block layout for scanned-PDF translations. Blocks reference stable translation segment IDs and retain coordinates, rotation, indentation, style, live header/footer text, table cell metadata, and non-text artwork boundaries. Before segment IDs are assigned, adjacent physical OCR line boxes that belong to the same semantic paragraph are coalesced into one layout block; numbered patent paragraphs stay together until the next paragraph marker, while columns, tables, headings, compact fields, and unrelated blocks remain separate. Because provider `readingOrder` can place a left-column title after the final right-column paragraph, text-only pages use a conservative geometry plan when two non-overlapping vertical columns are present; tables, drawings, wide body runs, and ordinary indents remain on the original single-flow path. The normalized layout remains one-to-one with translation segments. The gateway persists this file in the durable Canvas snapshot and workflow checkpoints so layout rendering survives stream completion, refresh, and task reattachment. |
| `translation_report.json` | Bounded completion report for chat handoff: status, document/segment counts, section headings, and representative source-target excerpts. It is used instead of replaying the full canvas body into the completion reply. |
| `translations/<docId>/draft.txt` | Named multi-file translation canvas content for one uploaded file |
| `todos.txt` | Task progress indicator |

Exact scanned-document translation waits for the layout cache hand-off before segment generation. If OCR reports layout work but the layout cache is still unavailable after the bounded hand-off window, the translation fails explicitly instead of silently falling back to a text-only canvas. A resumed QA-complete translation also restores `translation_layout.json` from its checkpoint before replaying the canvas.

### E. `reply_chunk`
Streaming text chunks for conversational replies (non-document responses).

```typescript
type ReplyChunkEvent = {
  type: "reply_chunk";
  data: {
    text: string;  // partial text chunk
    ts: number;
  };
};
```

For OA strategy selection, the backend also keeps a hidden `json:oa_options` block in `reply_chunk` for persistence and historical replay. Live rendering should prefer the structured `oa_options` event below.

### E.1. `oa_options`
Structured OA strategy cards emitted by `propose_oa_strategies`. Render these directly as clickable strategy buttons; do not wait for the hidden Markdown block in `reply_chunk`.

```typescript
type OaOptionsEvent = {
  type: "oa_options";
  data: {
    question: string;
    options: Array<{
      id: string;
      label: string;
      description: string;
      risk: string;
      prompt: string;
    }>;
    ts: number;
  };
};
```

### E.2. `canvas_paragraph_revision`
Paragraph-only AI revisions are routed by the LLM as `canvas_paragraph_revision`. The orchestrator does not call the full OA drafting tool and does not write the canvas directly. It emits a proposed replacement that remains pending until the user accepts it:

```typescript
type CanvasParagraphRevisionEvent = {
  type: "canvas_paragraph_revision";
  data: {
    revisedText: string;
    rationale: string;
    ts: number;
  };
};
```

The frontend owns the selected paragraph identity (`mode`, document id, paragraph index, current paragraph, and optional translation source paragraph). Accepting the proposal updates the existing OA canvas bundle or translation VFS paths through `PATCH /api/v1/sessions/:sessionId/canvas`; rejecting it leaves persisted content unchanged.

### F. `content_chunk`
Chunks of formal document content for typewriter effect in ArtifactsPanel.

```typescript
type ContentChunkEvent = {
  type: "content_chunk";
  data: {
    text: string;  // partial text chunk (~80 chars)
    ts: number;
  };
};
```

### G. `done`
Signals the stream is complete. Close the connection immediately.

```typescript
type DoneEvent = {
  type: "done";
  data: { ts: number };
};
```

---

## 5. Frontend Hook: `useAgentStream`

Location: `frontend/web/src/hooks/useAgentStream.ts`

### API

```typescript
const { state, run, abort } = useAgentStream();
```

### `state` shape

```typescript
type AgentStreamState = {
  agentStatus: "idle" | "supervisor" | "researcher" | "drafter" | "assistant" | "done" | "error";
  statusEvents: AgentStatusEvent[];     // full history of agent_status events
  toolEvents: ToolEvent[];              // full history of tool_execution events
  vfsFiles: Record<string, string>;     // { "facts.txt": "...", "draft.txt": "..." }
  draftChunks: string[];                // individual content_chunk texts
  draft: string;                        // assembled full draft (join of chunks)
  replyChunks: string[];                // individual reply_chunk texts
  reply: string;                        // assembled conversational reply
  sessionId: string | null;             // current session ID
  isStreaming: boolean;                 // true while SSE connection is open
  error: string | null;
};
```

### `run(query: string, sessionId?: string)`
Opens the SSE stream for the given query. Automatically aborts any in-flight stream first.

```typescript
// New conversation
await run("买卖合同违约金有没有上限？");

// Continue existing session
await run("那如果是劳动合同呢？", "session_abc123");
```

### `abort()`
Aborts the current SSE connection immediately.

---

## 6. Case Management API

### POST /api/v1/cases
Create a new case.

```typescript
// Request
{ "title": "专利侵权案件 - 华为 vs 三星" }

// Response 200
{
  "id": "case_abc123def456",
  "orgId": "default",
  "lawyerId": "user_xyz789",
  "title": "专利侵权案件 - 华为 vs 三星",
  "status": "open",
  "createdAt": "2024-03-20T10:00:00.000Z",
  "updatedAt": "2024-03-20T10:00:00.000Z"
}
```

### GET /api/v1/cases
List all cases for current user.

```typescript
// Response 200
[
  {
    "id": "case_abc123",
    "orgId": "default",
    "lawyerId": "user_xyz789",
    "title": "专利侵权案件",
    "patentNo": "CN202310123456.7",  // Auto-extracted from uploaded docs
    "applicant": "示例申请人",
    "filingDate": "2024-01-12",
    "oaIssueDate": "2026-07-01",
    "replyDeadline": "2026-09-01",
    "deadlineAt": "2026-09-01T00:00:00.000Z",
    "examiner": "张审查员",
    "examType": "第一次审查意见",
    "techField": "人工智能",
    "summary": "由专利申请文件提取的技术方案摘要。",
    "status": "active",
    "createdAt": "2024-03-20T10:00:00.000Z",
    "updatedAt": "2024-03-20T14:30:00.000Z"
  }
]
```

The optional structured fields are produced by the existing LLM document-intelligence prompts in `backend/services/agent-orchestrator/src/legal/prompts.ts`. Patent-application extraction persists `patentNo`, title, applicant, filing date, technical field, summary, and examiner; OA extraction persists application number, applicant, issue date, reply deadline, examiner, examination round/type, and the normalized `deadlineAt` when the returned deadline is parseable as a date. MongoDB remains the source of truth for these fields.

Case responses also include derived presentation fields: `caseStage`, `deadlineDays`, `documentCount`, `artifactCount`, `workbenchKinds`, `timelineEvents`, and `workflowTasks`. `workbenchKinds` is a structured array containing `oa` and/or `translation`, derived from persisted workflow state, patent metadata, and indexed artifact intent; dashboard workbench pickers must filter by this field instead of matching case titles. `caseStage` is computed from active background work, overdue/OA workflow, generated draft/translation review, authorization/closure, and persisted file-catalog state instead of mapping every legacy `open` case to “进行中”. `timelineEvents` is assembled from real case creation, upload/catalog, artifact, and deadline records. `workflowTasks` is assembled from current file-catalog work, active sessions, completed sessions, saved artifacts, and overdue deadlines; the frontend must render this array rather than inventing a fixed OA/translation step list.

### PATCH /api/v1/cases/:caseId/timeline
Update the two user-editable patent milestones without replacing AI-extracted case metadata. The response is the updated Mongo-backed case.

```typescript
// Request; either field may be omitted, and null clears that milestone.
{ "filingDate": "2026-01-16", "oaIssueDate": "2026-07-03" }
```

### GET /api/v1/cases/:caseId
Get single case details.

### POST /api/v1/cases/:caseId/sessions
Create a new chat session within a case.

```typescript
// Request
{ "title": "审查意见答复讨论" }

// Response 200
{
  "id": "session_abc123",
  "caseId": "case_xyz789",
  "lawyerId": "user_123",
  "threadId": "thread_def456",
  "title": "审查意见答复讨论",
  "createdAt": "2024-03-20T10:00:00.000Z",
  "updatedAt": "2024-03-20T10:00:00.000Z"
}
```

### GET /api/v1/cases/:caseId/sessions
List sessions for a case.

### GET /api/v1/sessions
List all sessions for current user (across all cases).

```typescript
// Response 200
[
  {
    "id": "session_xyz789",
    "caseId": "case_abc123",
    "title": "Patent OA reply",
    "updatedAt": "2024-03-20T10:00:05.000Z",
    "isActive": true
  }
]
```

`caseId` is optional. A free-form global-assistant conversation is persisted as a case-less session. It must not appear as a case cluster until the model emits a canvas-producing event.

For a new free-form request, `GET /api/v1/legal/stream` first emits `session_created`. If the model later emits `canvas_intent`, canvas content, or a persisted artifact VFS update, api-gateway creates one case, binds the existing session and its attached documents, and emits:

```typescript
{ "type": "case_created", "data": { "caseId": "case_abc123", "sessionId": "session_xyz789", "title": "会话标题" } }
```

The global assistant keeps ordinary replies in its drawer. On `case_created`, it opens the returned case and reattaches the same running session; it must not submit the user request a second time. When the LLM classifies a request as `translation`, api-gateway emits `canvas_intent: "translation"` and promotes the session before exact document extraction begins, so a slow file task already has a persistent workbench and a clickable dashboard task. The promoted `case_created` event and final case id are retained on the durable task for reconnect/replay. The compact drawer has no auto-send translation card: attachments use the normal composer and are submitted only when the user explicitly sends a message. OA, translation, and case-QA entry points may open the case picker, but selecting a case only enters the workspace and must never create a conversational turn by itself.

`isActive` indicates a background/reattachable legal stream is still running for that session. The workbench sidebar should show an inline loading state while true, then a warm completed reminder after the session transitions back to inactive until the user opens that session.

Opening an active session calls the legal stream with an empty query and the existing `sessionId`; api-gateway replays a compact current snapshot and attaches to the same in-memory task. It must not create or execute a second task. For segmented translation, the replay contains the latest `segments.json`, `draft_segments.json`, `draft.txt`, and `translation_progress` state rather than every obsolete per-segment/VFS update, so Trace resumes at the current count instead of visibly replaying from zero. The client also derives segment/progress state from these VFS snapshots. If the task completes between the active-session check and the re-attach request, the gateway returns a terminal `done` SSE event instead of a missing-query error. Closing or navigating away only detaches that browser transport: the gateway collector continues building the final reply/VFS bundle and persists it to MongoDB. `POST /api/v1/legal/sessions/:sessionId/cancel` is the explicit stop operation; it cancels the downstream stream, persists an `已取消` assistant message with the trace collected so far, releases the active slot, and rotates the session thread id.

### GET /api/v1/sessions/:sessionId/messages
Get message history for a session.

```typescript
// Response 200
[
  {
    "id": "msg_abc123",
    "sessionId": "session_xyz789",
    "role": "user",           // "user" | "assistant" | "system" | "tool"
    "content": "请帮我分析这份审查意见",
    "createdAt": "2024-03-20T10:00:00.000Z"
  },
  {
    "id": "msg_def456",
    "sessionId": "session_xyz789",
    "role": "assistant",
    "content": "好的，我来分析这份审查意见...",
    "createdAt": "2024-03-20T10:00:05.000Z"
  }
]
```

Assistant message `metadata.processingEvents` and `metadata.toolEvents` are persisted per message. History rendering must read those arrays from each message, so starting a later turn never erases the earlier reply's execution trace. User message `metadata.canvasContext` carries the selected paragraph card shown with that sent message.

The endpoint returns every persisted message in chronological order for the session, including assistant replies and `__DRAFT_READY__` Canvas payloads written by earlier durable workflow executions. `threadId` identifies one execution for cancellation, leases, and reconnect; it is not a conversation-history scope and must never be used to hide earlier turns. Cancelled or lease-lost late output is rejected or purged on the write path.

Message history stays lightweight: Canvas messages expose `metadata.canvasPayloadId` plus a hidden `__VFS_REF__:<payloadId>` marker, not the Base64 file bundle or a duplicate full-draft fallback. Legacy inline payloads and legacy referenced messages with a full-draft tail are compacted lazily when history is read. Selecting a historical session loads conversation metadata only; it does not auto-open a historical Canvas. The frontend requests `GET /api/v1/sessions/:sessionId/canvas/:messageId` only after the user explicitly opens that artifact, then hydrates the Canvas from the returned structured `files`. For segmented translations this response omits redundant `source.txt` and `draft.txt` copies when canonical `segments.json` and `draft_segments.json` checkpoints exist. This lazy endpoint enforces the same authenticated session access as message history.

### GET /api/v1/cases/:caseId/artifacts
Returns the generated-artifact directory for the whole case, aggregated across all sessions. Legacy assistant messages containing `__DRAFT_READY__` are indexed lazily into `case_artifacts`; each row includes `sessionId`, `messageId`, stable `artifactId`, title, kind, creation time, and `sessionTitle`. The frontend disambiguates repeated formal titles with session title plus time, then opens the exact source session/message/artifact.

---

## 7. Document Management API

### POST /api/v1/cases/:caseId/documents
Upload a document (base64 encoded). Every upload immediately enters lightweight catalog extraction; `agent_read` does not embed the full file, while `vectorize` additionally runs full parsing and Qdrant indexing.

```typescript
// Request
POST /api/v1/cases/:caseId/documents
Content-Type: application/json

{
  "filename": "审查意见通知书_CN202310123456.pdf",
  "base64Content": "JVBERi0xLjQK...", // Base64 encoded file content
  "intent": "agent_read",            // agent_read | vectorize
  "autoArchive": false                // true: match a case after lightweight extraction
}

// Response 200
{
  "id": "doc_abc123def456",
  "caseId": "case_xyz789",
  "lawyerId": "user_123",
  "filename": "审查意见通知书_CN202310123456.pdf",
  "type": "document",            // Replaced by the LLM-selected documentKind after catalog extraction
  "parseStatus": "pending",       // Will progress: pending → processing → completed/failed
  "catalogStatus": "pending",     // pending → processing → completed/failed, independent from embedding
  "mimeType": "application/octet-stream",
  "storagePath": "/uploads/doc_abc123def456.pdf",
  "sizeBytes": 245760,
  "uploadedAt": "2024-03-20T10:00:00.000Z",
  "deduplicated": false
}
```

Deduplication uses a byte-level SHA-256 identity scoped to the authenticated lawyer. A repeated upload in the same case reuses the logical record; a repeated upload in another case keeps a separate case relationship but reuses the canonical physical file through `registryId`. `GET /api/v1/documents` collapses these logical records into one file-center row and returns every linked case id, so the file center does not show the same bytes repeatedly while case-level provenance remains intact. Legacy documents are assigned content identities in a non-destructive background backfill; no historical logical document or source file is deleted.

**Catalog extraction contract:**

File semantics are classified by the LLM from file content, not by filename rules. The result is stored once on the MongoDB `documents` record:

```typescript
type DocumentCatalog = {
  catalogStatus: "pending" | "processing" | "completed" | "failed";
  catalogError?: string;
  caseNumber?: string;       // indexed product field; only when explicitly verified by the model
  replyDeadline?: string;    // indexed product field; only when explicitly verified by the model
  extractedMeta?: {
    schemaVersion: 1;
    sourceScope: "catalog" | "full";
    documentKind: string;
    category: string;
    summary: string;
    keyContent: string[];
    caseFields: Record<string, { value: string; evidence: string; verified: boolean; reviewed?: boolean }>;
    additionalFields: Array<{ label: string; value: string }>;
    citedReferences: Array<{ label: string; publicationNumber: string; relatedClaims: string[]; notes?: string }>;
    workflowSignal?: {
      value: "oa_pending" | "translation_review" | "authorization_complete" | "none";
      evidence: string;
      verified: boolean;
    };
    confidence?: number;       // 0..1; used with needsReview, never as a filename-routing rule
    notes: string;
    needsReview: boolean;
    extractedAt: string;
  };
};
```

### F.1. `canvas_artifact_chunk`
Streams one stable OA artifact directly into `canvas_artifacts.json` while the drafting model is still writing. This is separate from generic chat/content chunks so the correct canvas tab receives the typewriter text.

```typescript
type CanvasArtifactChunkEvent = {
  type: "canvas_artifact_chunk";
  data: {
    artifactId: "oa_opinion" | "oa_claims" | string;
    title: string;
    kind: string;
    text: string;
    reset?: boolean;
    ts: number;
  };
};
```

The final `vfs_update` snapshot remains authoritative and replaces any in-progress artifact state.

Verified case fields fill missing `cases` values. Human-reviewed fields use `reviewed: true` and may replace a previously extracted value. Unverified or evidence-free fields remain in `extractedMeta` for review and never overwrite case data. Unknown/non-patent documents keep their natural category and flexible `additionalFields`; they are not forced into a patent schema or marked for review merely because they have no patent number.

**Document Processing Tracks:**
1. Lightweight catalog path (all uploads and file-center batch imports): read native text from the first 2-3 pages plus the last page for paged files, persist that sample as `document_text_chunks.parseMode="catalog"`, then classify and extract core metadata. If the PDF has no usable native sample, catalog OCR is limited to the cover page so background preview work cannot occupy the provider with four long requests while exact/full extraction is running. Catalog failure remains isolated from exact/full status and cannot overwrite a catalog already upgraded from full text. This path does not embed the full file.
2. Deep task path (lazy/on-demand): OA generation, explicit `read_document_section`, or the file-center deep action triggers complete default parsing and Qdrant indexing. Translation may request exact full-document OCR for fidelity; its source is still archived in MongoDB even when the translation path does not need semantic indexing.
3. Current task and archive share the same document record. A completed light catalog does not block later full-document intelligence extraction. Full results upgrade `sourceScope` to `full`, merge cited references and flexible fields, and preserve fields confirmed by a human reviewer.
4. Subsequent agent requests receive only the case file catalog (`docId`, category, summary, key content, cited references, review/fullness flags). The model calls `read_document_section(docId)` when it needs original text; that call waits for on-demand parsing instead of injecting every case file body.
5. A verified `workflowSignal` can drive `cases.workflowStatus`: OA notice -> `oa_pending`, translation deliverable -> `translation_review`, authorization notice -> `authorized`. `oa_pending` outranks translation review, and an authorized case is not reopened by older files. Unverified or review-required signals never change the case state.
6. Canvas source text: `source.txt` and generated files are persisted in an independent `canvas_payloads` record. The assistant message keeps only `__VFS_REF__`, so ordinary history loading does not transfer the full Base64 bundle.
7. On API startup, missing/pending catalogs and catalog jobs left in `processing` for more than 15 minutes are re-queued. Catalog jobs retry with exponential backoff, and the file-center polling loop reflects the persisted result.

**Supported file types:** `.pdf`, `.doc`, `.docx`, `.txt`, `.md`, `.csv`, `.xml`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.tif`, `.tiff`

### GET /api/v1/cases/:caseId/documents
List all documents filed to a case. The response includes documents whose original `caseId` is the case and legacy documents linked through `workspaceCaseId`.

```typescript
// Response 200
[
  {
    "id": "doc_abc123",
    "caseId": "case_xyz789",
    "lawyerId": "user_123",
    "filename": "审查意见通知书.pdf",
    "type": "oa_notice",
    "parseStatus": "completed",
    "catalogStatus": "completed",
    "caseNumber": "CN202610000001.2",
    "replyDeadline": "2026-09-01",
    "extractedMeta": { "category": "审查意见通知书", "summary": "第三次审查意见，涉及创造性问题" },
    "reviewStatus": "pending",      // "pending" | "approved" | "rejected"
    "mimeType": "application/octet-stream",
    "storagePath": "/uploads/doc_abc123.pdf",
    "sizeBytes": 245760,
    "uploadedAt": "2024-03-20T10:00:00.000Z",
    "geminiFileUri": "https://generativelanguage.googleapis.com/...",
    "parentDocId": null,             // For document chaining (OA → Patent)
    "chainRole": "root"             // "root" | "node" | "leaf"
  }
]
```

### GET /api/v1/documents
List up to 500 document metadata records owned by the authenticated user, newest first. The file center uses this endpoint so legacy `temp_*` uploads remain visible after the formal case list loads.

Records with the same `contentHash` are collapsed into one logical file. The representative record is selected by structured extraction quality (`full` scope, completed parse/catalog state, review state, and metadata completeness); upload time is only a tie-breaker. When a full extraction completes, its metadata is also merged into hash-equivalent records for the same user while preserving reviewed case fields, so an older low-confidence catalog summary cannot replace usable file intelligence in the file center.

When an agent task reaches `done`, the workbench refreshes the workspace document list and the active case document list together with case metadata and generated artifacts. This replaces any lightweight upload-time catalog summary with the full extraction produced during translation or document analysis without requiring a manual page reload.

```typescript
// Response 200
Array<{
  id: string;
  caseId: string;            // Original storage owner; keeps storage:// history stable
  workspaceCaseId?: string;  // Optional formal case filing link
  linkedCaseIds?: string[];   // All logical case relationships for the same content
  duplicateCount?: number;    // Number of collapsed logical records
  filename: string;
  parseStatus?: "pending" | "processing" | "completed" | "failed";
  parseError?: string;
  deepRequestedAt?: string;    // present after explicit/agent-triggered deep processing
  ragStatus?: "indexed" | "pending" | "not_indexed"; // full-text retrieval index state
  catalogStatus?: "pending" | "processing" | "completed" | "failed";
  processingStage?: "catalog_queued" | "catalog_extracting" | "text_extracting" | "indexing" | "completed" | "failed";
  processingProgress?: { label: string; percent: number; current?: number; total?: number };
  autoArchiveStatus?: "pending" | "processing" | "linked" | "unfiled" | "failed";
  autoArchiveReason?: string;
  caseNumber?: string;
  replyDeadline?: string;
  extractedMeta?: DocumentCatalog["extractedMeta"];
  uploadedAt: string;
}>
```

### PATCH /api/v1/documents/:docId/case
File a user-owned legacy document into a formal case without changing its original `caseId` or historical `storage://` URI.

```typescript
// Request
{ "caseId": "case_abc123" }
```

### DELETE /api/v1/cases/:caseId/documents/:docId
Delete a document.

```typescript
// Response 200
{ "status": "deleted" }
```

### PATCH /api/v1/cases/:caseId/documents/:docId/status
Update document review status (human review workflow).

```typescript
// Request
{ "reviewStatus": "approved" }  // "pending" | "approved" | "rejected"

// Response 200
{ "status": "updated", "reviewStatus": "approved" }
```

### GET /api/v1/internal/documents/:docId/text
Internal cached-text endpoint used by agent helpers. The endpoint returns cached text plus readiness metadata. For default reads it may reuse an already-completed `exact` cache or MongoDB text chunks. `wait=true` triggers lazy full parsing and waits up to five minutes, which is the mode used by `read_document_section` after the model chooses a catalog entry.

```typescript
// Response 200
{
  "filename": "office-action.pdf",
  "text": "",
  "parseStatus": "processing", // "pending" | "processing" | "completed" | "failed"
  "ready": false,
  "parseMode": "default",       // requested mode: "default" | "exact"
  "sourceParseMode": "default"  // actual text source; may be "exact" when default reuses exact cache
}
```

### GET /api/v1/documents/:docId/text
Authenticated counterpart used by the workbench center preview, including the default PDF preview. The gateway verifies that the document belongs to the signed-in lawyer. It returns full cached text when available; otherwise it returns the persisted lightweight catalog sample with `ready: true`, `partial: true`, and `sourceScope: "catalog"` instead of triggering full OCR merely because the user opened preview. A legacy document marked catalog-complete but missing its persisted sample queues a forced lightweight catalog backfill and returns `202`; pending catalog work stays on that lightweight path. The preview panel polls every two seconds while open and renders the sample automatically, with a two-minute upper bound. PDFs use this lightweight text view by default so navigation does not repeatedly initialize the browser PDF renderer; the user can explicitly open the original file when page-accurate layout is required.

### GET /api/v1/documents/:docId/raw
Authenticated source-file stream used by image preview and the explicit "open original" action. The gateway verifies document ownership, emits the correct PDF/image/text/Word MIME type, and supports HTTP byte ranges when a user explicitly opens a PDF in the browser viewer. PDF/DOC/DOCX/TXT/MD/CSV use `/text` for the default readable in-app preview and retain `/raw` for opening/downloading the original.

### GET /api/v1/documents/:docId/pages/:pageNumber/image
The translated side keeps live header/footer text inside the band rule and gives ordinary prose one document-wide body margin, so a paragraph continuation cannot shift horizontally after a source page break. Translated-image requests are keyed by a stable serialized payload; unrelated React object identity changes must not restart image rendering or leave the image-writing status visible after a PNG has arrived.
Authenticated, ownership-checked PNG rendering of one PDF page. The translation canvas uses it as the immutable left-side source page in the layout review view. The right side reconstructs the translated document from the same stable layout-block-to-segment mapping: header/footer text is live DOM text, tables are CSS-grid cells, ordinary text remains editable document flow, and preserved body diagrams keep their raster/vector artwork. This keeps every translated character visible without turning the translated page into a screenshot.

### GET /api/v1/documents/:docId/pages/:pageNumber/blocks/:blockId/image
Authenticated, ownership-checked rendering for an immutable layout media block (`figure`, `formula`, or `barcode`). The gateway resolves the block from the server-side exact-layout cache and expands the crop to include its associated figure-text labels. A drawing-only page uses the complete region between the detected header and footer instead of trusting a partial OCR figure box; clients cannot supply an arbitrary crop rectangle.

### POST /api/v1/documents/:docId/pages/:pageNumber/blocks/:blockId/translated-image
The renderer pads each source-label mask to cover the complete glyph area. When at least three labels show that a complete drawing shares one 90/270-degree orientation, it first rotates the drawing into its final upright coordinate system and then applies every translated label there; isolated vertical labels do not rotate an otherwise upright diagram. A minority OCR label with the opposite 90-degree metadata therefore cannot acquire an extra 180-degree turn. The same figure renderer is used by editable Word figure blocks and by the page-faithful PDF compositor.
Authenticated translated-media renderer. The request body carries both `{ translationTargets: Record<segmentId, string>, translationBlockTargets: Record<blockId, string> }`. `translationTargets` keeps the editable VFS segment contract, while `translationBlockTargets` bridges those targets to the server-owned exact-layout cache, whose persisted blocks predate segment assignment. The gateway resolves only block IDs from that owned layout, masks the original diagram-label pixels, and writes the latest translated labels back at their original coordinates and rotation. Horizontal-label masks stay tightly bounded to the OCR glyph box so flowchart borders and connector lines are not erased; quarter-turned labels retain their provider-specific shifted-box tolerance. The canvas displays the resulting PNG as one translated image; transparent label hotspots reopen the existing paragraph editor and terminology controls in place rather than listing a separate “图中文字译文” section.

### POST /api/v1/documents/:docId/pages/:pageNumber/translated-image
Whole-page translated-image fallback for pages whose OCR contains figure labels but no enclosing figure block. It renders only the body region between the preserved page bands, so the translated canvas does not duplicate the header or footer.

### GET /api/v1/documents/:docId/pages/:pageNumber/bands/:band/image
Authenticated legacy/source page-band renderer where `band` is `header` or `footer`. It remains available for source inspection and diagnostics. The translated Canvas continues to render live target text rather than using this crop. Layout-backed export composes target header/footer text onto the authenticated complete source page instead of stitching partial band crops, so logos and page artwork are preserved without duplicating a band image.

Exact PDF OCR uses one process-wide FIFO provider budget (`DOCUMENT_OCR_GLOBAL_CONCURRENCY`, default `3`). Per-document layout workers use the same ceiling, so simultaneous translation and OA tasks share three provider slots instead of each opening an independent burst. Queue waits longer than one second are logged as `provider_slot_acquired` with wait time and queue depth for production diagnosis. OCR is visual transcription rather than legal reasoning, so Gemini thinking is disabled by default (`GEMINI_OCR_THINKING_BUDGET=0`; set `auto` only for a measured A/B run). Structured-layout calls have their own 60-second deadline and at most two normal attempts plus two single-page recovery attempts, preventing a stalled request from multiplying into an unbounded document delay. Scan-heavy PDFs reuse the structured page result as both translation text and layout; a missing structured response retries through the structured recovery path instead of opening a redundant 120-second plain-OCR request. Whole-document inline OCR calls have a 180-second stop-loss (`GEMINI_INLINE_TIMEOUT_MS`) so long OA PDFs are not abandoned at 45 seconds. Segmented translation uses the same conservative provider fan-out (`TRANSLATION_BATCH_CONCURRENCY`, default `3`) so a large translation does not starve a simultaneous OA task; DeepSeek V4 translation explicitly disables thinking and retains native JSON mode so the output budget is spent on deterministic segment payloads rather than hidden reasoning followed by empty or truncated JSON. Any final missing segment is sent through the complete retry and focused-recovery path before reconciliation can pass.

### POST /api/v1/documents/:docId/catalog
Authenticated retry endpoint for a failed or legacy catalog extraction. It queues a forced lightweight extraction, including already-completed legacy records that need a catalog preview backfill, and returns `{ id, catalogStatus: "pending" }` without starting Qdrant embedding.

### POST /api/v1/documents/:docId/deep-parse
Authenticated lazy deep-processing endpoint. It verifies document ownership, queues complete default parsing with Qdrant indexing, records `deepRequestedAt`, and returns `{ parseStatus: "processing", ragStatus: "pending", tier: "deep" }`. Existing full-text caches are reused for embedding rather than skipping the index step. If a preview warmup and deep request overlap, the deep marker is re-read before completion so indexing is not lost. The same deep path is used when the Agent chooses a catalog item through `read_document_section`; immediately readable TXT or cached text is returned to the current task without delay while the first missing Qdrant index is queued in the background. Failed indexing remains visible as `ragStatus: "not_indexed"` and can be retried from the file center.

### PATCH /api/v1/documents/:docId/catalog-review
Authenticated human-review endpoint for a low-confidence catalog. The payload may include `category`, `summary`, `notes`, and optional `caseFields` (`caseNumber`, `caseTitle`, `applicant`, `inventor`, `patentAgency`, `patentAgent`, `filingDate`, `oaIssueDate`, `replyDeadline`, `examiner`, `examinationRound`). Empty fields are not required for unrelated/non-patent documents. Confirmed fields are stored with `evidence: "用户人工核对"`, `verified: true`, and `reviewed: true`; `needsReview` is cleared and verified case fields are applied to the filed case. Patent dates shown in the case information panel use full `YYYY/MM/DD`-style display including the year.

Completed document cards expose `重新提取信息`, which calls `POST /api/v1/documents/:docId/catalog` with the existing forced catalog path. This lets older already-processed patent files adopt newly added extraction fields without re-uploading or re-running translation.

### File-center batch import
The top-right file-center action is only `批量导入`; case selection is intentionally deferred until after the user chooses files. The destination dialog offers `AI 自动归档` (recommended) or one explicit existing case. AI mode uploads under an isolated `temp_import_*` scope with `autoArchive: true`; after lightweight extraction the orchestrator compares structured catalog facts with the user's existing cases. It links only a returned candidate id and otherwise leaves the file safely in `待归档`—it never guesses or creates a case.

Ordinary files use `POST /api/v1/cases/:caseId/documents` with `intent: "agent_read"`; ZIP/RAR files use the two-stage archive endpoints below. Each imported child enters the same lightweight catalog path. Archive summary rows retain all imported child `documentId` values and remain `cataloging` until every child is terminal, then auto-dismiss after six seconds. Three-second background polling silently reconciles rows by id; it never toggles the entire directory back to a loading placeholder. `processingStage` and `processingProgress` drive an in-row progress bar for lightweight extraction, full-text extraction, and indexing. Failed catalogs can be retried, `needsReview` catalogs can be manually confirmed, and light-only files can explicitly enter deep processing.

### POST /api/v1/cases/:caseId/archive-imports
Upload and validate one `.zip` or `.rar` archive. The gateway validates signature, paths, duplicate names, entry count, per-file size, total expanded size, and compression ratio before creating document records. Supported children are PDF, Word, text/XML/CSV, and common image formats. The archive limit is 30MB, at most 100 entries, at most 35MB per child, and at most 120MB expanded.

```typescript
// Request
{ "filename": "案件材料.zip", "base64Content": "...", "autoArchive": false }

// No password required: extraction and child uploads finish before this response.
{
  "status": "completed",
  "importId": "archive_abc",
  "imported": 3,
  "skipped": 1,
  "failed": 0,
  "results": [{ "filename": "OA.pdf", "status": "imported", "documentId": "doc_abc", "deduplicated": false }]
}

// Encrypted archive: no child document has been created yet.
{
  "status": "password_required",
  "importId": "archive_abc",
  "entries": [{ "filename": "OA.pdf", "sizeBytes": 120000, "encrypted": true, "supported": true }]
}
```

### POST /api/v1/archive-imports/:importId/unlock
Submit `{ "password": "..." }`. A wrong password returns `status: "password_required"` with a retryable error and does not create child records. A correct password returns the same `completed` result as archive creation. The password is never persisted.

### DELETE /api/v1/archive-imports/:importId
Cancel a password-waiting import. The temporary archive and Mongo import record are removed immediately. The frontend must call this endpoint when the password dialog is cancelled.

### GET /api/v1/cases/:caseId/translations
List translations generated for documents in a case.

```typescript
// Response 200
[
  {
    "id": "trans_abc123",
    "documentId": "doc_xyz789",
    "srcLang": "zh",
    "tgtLang": "en",
    "sections": [
      {
        "id": "sec_001",
        "source": "本发明涉及一种...",
        "target": "The present invention relates to...",
        "status": "draft"
      }
    ],
    "version": 1
  }
]
```

### PUT /api/v1/cases/:caseId/translations
Save user-edited translation sections back to the server.

```typescript
// Request
{
  "sections": [
    { "id": "sec_001", "target": "The present invention relates to..." }
  ]
}

// Response 200
{ "status": "saved", "updatedCount": 1 }
```

### Document Reference in AI Chat

Documents can be referenced in SSE chat queries using the `storage://` URI scheme:

```
GET /api/v1/legal/stream?q=请分析这份审查意见 storage://case_abc123/doc_xyz789
```

The backend resolves the URI, fetches document content, and injects it into the AI context.

---

## 8. Document Export API

### POST /api/v1/cases/:caseId/export/docx
Export the active canvas document as a Word document (.docx). Ordinary drafts and layout-backed translations both use native Word paragraphs, headings, tables, headers, and footers so their text remains editable after download. Layout-backed sections retain the authenticated source page's physical width, height, margins, one/two-column flow, reading order, font emphasis, and table structure; preserved diagrams remain figure images because their artwork is not a Word text structure. Figure images are scaled by their authenticated source-region width and height inside the source-sized section rather than replacing the complete page. A cover with editable content in both physical halves above a lower diagram uses a borderless two-cell Word table for the upper text and a bounded lower-diagram scale, preventing either region from spilling onto a continuation page. The DOCX path never inserts a full-page screenshot behind the document text.

```typescript
// Request
POST /api/v1/cases/:caseId/export/docx
Content-Type: application/json

{
  "draftContent": "# 答复审查意见通知书\n\n## 一、关于新颖性...\n\n..."
}

// Response
// Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document
// Content-Disposition: attachment; filename=flowmind_export_1711189200000.docx
// Body: Binary DOCX file
```

**Frontend implementation:**
```typescript
const exportContent = isTranslation
  ? translatedParas.join("\n\n")
  : isOaDrafting
    ? currentOaDoc
    : (editedDraft || draft);

const response = await fetch(`/api/v1/cases/${caseId}/export/docx`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  credentials: "include",
  body: JSON.stringify({
    draftContent: exportContent,
    ...(translationLayout?.docId ? {
      translationLayoutDocId: translationLayout.docId,
      translationTargets: Object.fromEntries(
        orderedSegments.map((segment, index) => [segment.id, translatedParas[index] || ""])
      ),
      translationBlockTargets: Object.fromEntries(
        translationLayout.pages.flatMap(page => page.blocks
          .filter(block => block.segmentId)
          .map(block => [
            block.id,
            translatedParas[segmentIndexById[block.segmentId!]] || ""
          ])
        )
      ),
    } : {})
  })
});
const blob = await response.blob();
```

### POST /api/v1/cases/:caseId/export/pdf
Export the active canvas document as a PDF. Layout-backed translations first generate the same native, editable Word structure as DOCX export and convert it with headless LibreOffice, so Word and PDF cannot diverge on normalized figure rotation, translated label coverage, or pagination. If Office conversion is unavailable, the authenticated source-page compositor remains the fixed-layout fallback. Ordinary non-layout drafts use the same LibreOffice-first path and retain the existing flowing `pdfkit` fallback.

Request body is identical to DOCX:

```typescript
{
  "draftContent": string;
  "translationLayoutDocId"?: string;
  "translationTargets"?: Record<string, string>;
  "translationBlockTargets"?: Record<string, string>;
}
```

When the optional translation-layout fields are present, DOCX rebuilds native Word structures from the server-owned layout cache and PDF normally converts that exact document structure. Meaningful header/footer targets therefore remain native text in both outputs; identifiers, page labels, formulas, barcodes, and diagram artwork remain unchanged unless a stored target explicitly replaces their text. The fixed-layout fallback compositor fits target text using the source `fontScale`, alignment, emphasis, rotation, and normalized block geometry, expands undersized multi-line OCR boxes upward, clips target glyphs to their resolved lane, and gives body text enough trailing coverage to remove source-line remnants without covering header artwork. The latest edited target text is resolved through the stable block-to-segment mapping; `translationBlockTargets` bridges persisted layout blocks that predate segment assignment. Layout OCR must return the physical axis-aligned visible-glyph box even for sideways text; rotation remains separate metadata. Unnormalized figures still recognize legacy 270-degree logical run boxes. For a complete sideways drawing, the renderer maps raw source boxes into the already-upright crop, wraps continuous CJK labels inside narrow boxes, applies all covers before any translated text, and audits residual source labels in either Latin or CJK scripts before producing the final image. Exact scanned-PDF cache `pdf-layout-blocks-v25` adds three independent cropped raster coordinate-audit passes for every page that contains a diagram with translatable labels: the API renders the page to pixels, crops the diagram at high resolution, normalizes a sideways crop when needed, and audits native, enlarged/sharpened, and enlarged grayscale-normalized variants with the centralized structured-layout prompt before mapping geometry back into the original page. The native audit owns coordinate refinement; the enhanced variants corroborate missing labels without overwriting those coordinates. Existing labels match by exact text first and then by nearby visual position. A label absent from the first full-page extraction is appended when any two audit variants corroborate its text or location, even if the native crop missed it. Same-location blocks are collapsed only when their text matches; a corroborated complete multi-line label replaces a shorter contained label, while distinct adjacent lines remain separately translatable. A label seen by only one audit is ignored. Multi-line box labels must keep all natural-language lines, and natural-language figure-title words stay translatable even beside an unchanged figure identifier. This corrects zoom-dependent omissions without creating duplicate or orphan labels. The layout normalizer also joins indented physical continuation lines into their owning list item and keeps bracketed patent paragraphs together until the next paragraph marker, so Web editing, DOCX, and PDF share one logical block instead of one block per printed line. On prose pages, diagram safety padding is clipped at the nearest unrelated text block, so a translated footer or caption cannot be absorbed into the raster crop and remain visible in its source language. Tiny OCR figure fragments dominated by one enclosing diagram are not rendered or exported as additional images. A figure-only source page uses one full-page media carrier even when OCR finds multiple diagrams on that page, because the authenticated media endpoint already returns the complete page-body crop; prose pages still preserve independent media blocks.

Exact scanned-PDF cache `pdf-layout-blocks-v26` supersedes v25 by requiring cropped audits to corroborate the same visual location. Repeated text at distant positions can no longer confirm or append a duplicate label; OCR wording may still differ slightly when two audits point to the same source glyphs.

Translated-image renderer `translated-layout-v27` treats Tesseract word boxes as source-glyph masks, not as translated text lanes. For a label surrounded by a complete nearby axis-aligned diagram cell, the renderer detects the four source borders and fits the editable target label inside that larger cell before compositing; free-form labels without a complete rectangle keep their audited coordinates. This prevents longer Chinese labels from overlapping while preserving callout numbers, connector lines, and neighboring cells. The versioned render signature invalidates older translated figure artifacts without changing source OCR or unrelated document rendering.

Translated-image renderer `translated-layout-v12` closes the figure-translation loop after the first overlay. On the first uncached render it audits both the native translated crop and an enlarged normalized copy for residual CJK glyphs. A residual is eligible for repair only when its visual location maps back to an existing translatable source `figure_text` block that already has a target translation; the renderer never invents or retranslates text. The correction reuses that stored target, expands the source cover through the detected residual box, preserves untranslated suffixes such as figure identifiers, and is cached with the final image. Audit failure is non-destructive and leaves the first-pass render available while emitting a structured warning.

Translated-image renderer `translated-layout-v13` supersedes v12 by auditing the untouched normalized source crop rather than only the provisional translation. Same-location contained labels are collapsed before drawing, so a complete title such as `图 7C` suppresses a shorter duplicate `图`. The source audit relocates an existing translation when persisted coordinates do not agree with the visible glyphs, removes an unvalidated duplicate coordinate when another occurrence of the same label is visually confirmed, and may recover a page-local missed label only from an exact or contained source phrase that already has a target elsewhere in the same document. It still never requests a new translation during rendering; native and enhanced source audits supply geometry while persisted segment/block targets supply all replacement text.

Translated-image renderer `translated-layout-v14` keeps v13's document-wide target reuse but separates validation from repair. One structured OCR batch contains native and enhanced untouched-source images plus the provisional translated image. Source-image results only validate positions, relocate a text-proven mismatch, or erase an unvalidated duplicate; they do not repaint labels whose existing placement already agrees. The provisional-image result repairs only CJK text that remains visible after the first overlay. This preserves fine drawing lines and small labels on dense figures while retaining the missing-label and shifted-coordinate recovery.

Translated-image renderer `translated-layout-v15` composites every white source-text cover before drawing any translated label, so an adjacent correction cannot erase English text written earlier in the same dense diagram. Source-audit and provisional-residual corrections that share a target and visual location are merged by box union before compositing; the full confirmed source glyph area therefore wins over a smaller residual fragment instead of being replaced by it.

Translated-image renderer `translated-layout-v16` adds guarded tolerance around relocated source-glyph boxes so a visibly shifted source run is fully covered instead of leaving the last CJK glyphs beside the English replacement. Same-location labels whose target strings differ by at most two OCR edits are treated as alternate readings; the renderer keeps the candidate with more alphabetic evidence and fuller source/target text, preventing pairs such as `I/O Device A` and `/0 Device A` from being drawn on top of each other.

Translated-image renderer `translated-layout-v17` narrows v16's cover tolerance: ordinary and missing-label corrections use the audited box without blanket expansion. Only a normalized sideways diagram whose same-location visible residual is a contained or near-identical fragment of the mapped source label receives extra trailing-axis coverage. This targets shifted final glyphs without erasing adjacent line art or the borders of unrelated labels.

Translated-image renderer `translated-layout-v18` applies that trailing tolerance on the normalized text axis (`xMax`) rather than the page's vertical axis. A partial horizontal residual at the end of a label such as `Mobile control` is therefore covered on the side where the source glyphs remain, while the label's vertical bounds and neighboring diagram rows stay unchanged.

Translated-image renderer `translated-layout-v20` rotates a sideways crop before composing its translation overlay, maps each source box into that final upright coordinate system, forces mixed 90/270-degree OCR labels to the same upright orientation, and wraps continuous CJK targets by character inside narrow diagram cells. Rotated diagrams also run residual-label repair for Latin-source as well as CJK-source text, so source English cannot remain visible merely because the target language is Chinese.

Translated-image renderer `translated-layout-v21` audits the normalized source image only. A repair must match the source label text, repeated labels must also match their stored location, and target-language text already present in the provisional render cannot create another repair. Matched labels are consolidated by their source block before the renderer clears the old box and writes one final target, preventing repeated `DATA`/`RING` labels or already-rendered Chinese from multiplying across a dense patent drawing.

Translated-image renderer `translated-layout-v22` uses the audited glyph boxes only as tight source-text masks; it never unions distant OCR rectangles and never uses an audit to add a second translated label. After masking, it writes the stored target once at the normalized layout position. Target text can use up to six fitted lines and is clipped to its own label mask as a final overlap guard, preserving surrounding diagram borders and neighboring labels.

Translated-image renderer `translated-layout-v23` replaces model-generated residual masks with local Tesseract TSV word-line boxes on the already-upright crop. Only OCR lines that match a server-owned translatable source label are masked; figure IDs, numeric references, borders, and unmatched diagram marks remain untouched. The API image includes `tesseract-ocr`, so this precise mask step is local, bounded, provider-independent, and does not add another translation/OCR model request.

Translated-image renderer `translated-layout-v24` keeps every matched Tesseract line box. Adjacent physical rows inside one diagram cell are not deduplicated merely because their boxes are close, so multiline source labels such as `IMAGE / ANNUAL / RING / DATA` are masked line by line while repeated OCR copies are avoided upstream by the single local Tesseract pass.

Translated-image renderer `translated-layout-v25` treats the upright Tesseract word boxes as the final positioning authority for a rotated drawing. It derives each label stack from the source-owned phrase and target mapping, rebuilds one upright target inside each physical diagram cell, and does not reuse the conflicting coordinates from an opposite-orientation OCR audit. Joined OCR tokens are split back into their source-word fragments before cell grouping. Source wording is covered by the physical label region, then long horizontal and vertical strokes are restored directly from the untouched source pixels so flowchart frames and separators survive without repainting the removed English glyphs. CJK width fitting is conservative and every target remains clipped to its own cell, preventing adjacent labels from overlapping.

The translation acceptance path must verify rendered output as well as signatures: a layout-backed DOCX preserves original page dimensions while exposing translated paragraphs, tables, headers, and footers as editable Word XML; only preserved diagrams remain image media. It restores verified two-column patent prose and creates no accidental continuation page for a figure. The layout-backed PDF must keep the same page count and physical geometry after converting that Word structure; the page-image compositor remains a fallback only. Acceptance renders the DOCX with LibreOffice, inspects every page, checks that body text is selectable/editable in the package, and separately inspects rotated diagram pages for upright labels, non-overlap, and complete source-text coverage in both DOCX and PDF. Rendering changes must also pass the committed `S003_US20040267698A1` page-4 golden: exact dimensions, bounded pixel delta, material replacement in all 17 translated cells, and a protected-pixel budget outside those cells.

Test releases build immutable Web, Agent, and API images on GitHub Actions and push commit-SHA tags to GHCR. The test VPS only pulls those images and runs Compose with `--no-build`; the rollout records the previous image references and restores them if the internal API health check or revision-label verification fails. This keeps Next.js and NestJS compilation off the small test host while retaining the local `build` definitions as a developer fallback. The deploy job allows a 30-minute outer window and up to ten minutes of bounded internal API warm-up checks because the LibreOffice/font-enabled gateway can initialize slowly on the small VPS after a cold image replacement.

---

## 9. Terminology Management API

All endpoints under `/api/v1/terminology`. Terms are isolated by both `orgId` and the authenticated `user.id`; users in the same organization do not share personal translation glossary entries.

### GET /api/v1/terminology
List all terms for the current user.

```typescript
// Response 200
{
  "terms": [
    {
      "id": "term_abc123",
      "orgId": "default",
      "zh": "权利要求",
      "en": "Claims",
      "domain": "patent",
      "source": "system",
      "terms": { "zh": "权利要求", "en": "Claims" },
      "sourceLanguage": "zh",
      "targetLanguage": "en",
      "projectId": "case_abc123",
      "patentFamilyId": "family_cn_001",
      "confidence": 1,
      "confirmationLevel": "confirmed",
      "version": 2,
      "status": "active",
      "isPreferred": true,
      "conflictGroupId": null
    }
  ]
}
```

Terms support Chinese, English, Japanese, and Korean values. Governance scope and provenance fields are optional, but every stored term receives source/target language, source, confidence, confirmation level, status, preference, and version defaults. Historical migration preserves explicit confirmed records; only records with an explicit user-confirmation/manual/edit provenance are promoted to confirmed, while unproven candidates remain suggested. Conflicting translations for the same source term share a conflict group; only a confirmed preferred entry is injected into translation prompts. Rejected or quarantined entries are excluded. API writes validate language fields and surface non-2xx responses to the UI; a text selection must never be silently written as both Chinese and English.

### PATCH /api/v1/terminology/:id
Directly edit a user-owned term or its governance metadata. The update increments `version`, records bounded revision history, and can make one entry preferred within its conflict group.

```typescript
// Request
{
  "terms": { "zh": "权利要求", "en": "claim" },
  "domain": "patent",
  "confidence": 1,
  "confirmationLevel": "confirmed",
  "isPreferred": true
}
```

### POST /api/v1/terminology
Add a single term.

```typescript
// Request
{
  "zh": "说明书",           // Required
  "en": "Description",     // Required
  "domain": "patent",      // Optional
  "source": "manual"       // Optional (set to "manual" if omitted)
}

// Response 200
{
  "id": "term_def456",
  "orgId": "default",
  "zh": "说明书",
  "en": "Description",
  "domain": "patent",
  "source": "manual"
}
```

### POST /api/v1/terminology/bulk
Save multiple terms for the current user. Used by the translation canvas "save all glossary suggestions" action.

```typescript
// Request
{
  "terms": [
    { "zh": "通信装置", "en": "communication apparatus", "domain": "计算机通信", "source": "translation" }
  ]
}

// Response 200
{
  "saved": 1,
  "terms": [
    { "id": "term_x", "orgId": "default", "userId": "user_123", "zh": "通信装置", "en": "communication apparatus", "domain": "计算机通信", "source": "translation" }
  ]
}
```

### POST /api/v1/terminology/extract-edit
Extract reusable terminology from a paragraph edit. The frontend computes word-level diffs and sends the source paragraph plus original/revised target paragraph; the agent service returns candidate `zh` / `en` glossary pairs for user confirmation.

This endpoint is designed as a non-blocking translation UX helper: if the source paragraph is unavailable, the model response is malformed, or extraction times out, it returns `200` with an empty or conservative low-confidence candidate list instead of interrupting the reading flow.

```typescript
// Request
{
  "sourceParagraph": "source paragraph...",
  "originalTarget": "The feature relates to signal processing.",
  "revisedTarget": "The feature pertains to signal processing.",
  "edits": [{ "before": "relates", "after": "pertains" }]
}

// Response 200
{
  "terms": [
    {
      "zh": "source term",
      "en": "pertains to",
      "previousEn": "relates to",
      "domain": "计算机通信",
      "confidence": 0.86,
      "note": "User changed the recurring legal/technical expression."
    }
  ]
}
```

### POST /api/v1/terminology/import
Bulk import terms from an Excel file (.xlsx).

```typescript
// Request
{
  "base64Content": "UEsDBBQAAAAI..."  // Base64-encoded .xlsx file
}

// Response 200
{
  "imported": 156,
  "skipped": 3
}
```

**Excel format expected:** Columns: `zh` (Chinese term), `en` (English term), `domain` (optional), with header row. Imported rows are written to the current user's personal glossary.

### DELETE /api/v1/terminology/:id
Delete a single term.

```typescript
// Response 200
{ "ok": true }
```

---

## 10. Knowledge Base / RAG Search API

### GET /api/v1/knowledge/search
Search the vector knowledge base (Qdrant).

```typescript
// Request
GET /api/v1/knowledge/search?q=专利侵权赔偿标准&collection=laws

// Query Parameters
// q: string (required) - Search query text
// collection: "laws" | "cases" | "patents" (default: "laws")

// Response 200
{
  "results": [
    {
      "id": "chunk_abc123",
      "score": 0.89,
      "content": "《专利法》第六十五条 侵犯专利权的赔偿数额...",
      "metadata": {
        "source": "专利法",
        "chapter": "第七章",
        "article": "第六十五条"
      }
    }
  ],
  "collection": "laws",
  "query": "专利侵权赔偿标准"
}
```

### GET /api/v1/knowledge/health
Check vector database health status.

```typescript
// Response 200
{
  "status": "healthy",
  "collections": {
    "laws": { "status": "ready", "docCount": 15234 },
    "cases": { "status": "ready", "docCount": 8921 },
    "patents": { "status": "ready", "docCount": 42103 }
  }
}

// Response 200 (degraded)
{
  "status": "degraded",
  "collections": {
    "laws": { "status": "unreachable", "docCount": 0 },
    "cases": { "status": "unreachable", "docCount": 0 },
    "patents": { "status": "unreachable", "docCount": 0 }
  },
  "error": "Connection refused"
}
```


---

## 11. Simple Chat API (Non-Agent)

Single-turn chat endpoint for direct LLM interaction (no agent orchestration).

### POST /api/chat

```typescript
// Request
{
  "model": "legal-supervisor",       // Model ID from GET /api/models
  "prompt": "什么是专利权的保护范围？",
  "useWebSearch": false,             // Optional: enable web search grounding
  "imageDataUrl": "data:image/png;base64,...",  // Optional: image for vision models
  "imageDetail": "auto"              // Optional: "auto" | "low" | "high"
}

// Response 200
{
  "ok": true,
  "model": "legal-supervisor",
  "provider": "Google",
  "durationMs": 1523,
  "usage": {
    "promptTokens": 245,
    "completionTokens": 512,
    "totalTokens": 757
  },
  "responseCost": 0.0023,
  "text": "根据《专利法》第五十九条，发明或者实用新型专利权的保护范围..."
}

// Response 200 (error)
{
  "ok": false,
  "durationMs": 5023,
  "responseCost": 0,
  "error": "Model timeout after 180s"
}
```

---

## 12. Dashboard APIs

### GET /api/me/dashboard
Get current user's usage dashboard. Requires `user` role.

```typescript
// Query: ?days=14 (optional, default 14)

// Response 200: UserDashboard
{
  "user": { /* UserProfile */ },
  "summary": {
    "requestCount": 234,
    "successCount": 228,
    "failureCount": 6,
    "successRate": 0.974,
    "totalTokens": 1245000,
    "promptTokens": 623000,
    "completionTokens": 622000,
    "searchCount": 45,
    "imageCount": 12,
    "responseCost": 3.45,
    "averageDurationMs": 2340,
    "lastSeen": "2024-03-20T14:00:00.000Z"
  },
  "daily": [
    { "day": "2024-03-20", "label": "3/20", "requestCount": 15, "totalTokens": 45000, "responseCost": 0.23 }
  ],
  "modelMix": [
    { "modelId": "legal-supervisor", "label": "Legal Supervisor", "provider": "Google", "count": 120, "successCount": 118, "totalTokens": 600000, "responseCost": 1.80, "successRate": 0.983 }
  ],
  "featureMix": [
    { "label": "Web Search", "value": 45 },
    { "label": "Image Upload", "value": 12 }
  ],
  "recent": [
    { "id": "log_abc", "createdAt": "2024-03-20T14:00:00.000Z", "success": true, "promptPreview": "什么是...", "totalTokens": 757, "responseCost": 0.002, "durationMs": 1523, "useWebSearch": false, "hasImage": false, "userId": "user_123", "userName": "张律师", "identifier": "lawyer@example.com", "modelId": "legal-supervisor", "modelLabel": "Legal Supervisor", "provider": "Google", "error": "" }
  ]
}
```

### GET /api/admin/dashboard
Admin-only system-wide dashboard. Requires `admin` role.

```typescript
// Query: ?days=30 (optional, default 30)

// Response 200: AdminDashboard
{
  "summary": { /* DashboardSummary + userCount + activeUsers */ },
  "daily": [ /* DailyUsagePoint[] */ ],
  "modelMix": [ /* ModelMixItem[] */ ],
  "providerMix": [
    { "provider": "Google", "count": 500, "totalTokens": 2500000, "responseCost": 7.50 }
  ],
  "featureMix": [ /* FeatureMixItem[] */ ],
  "userLeaderboard": [
    { "userId": "user_123", "requestCount": 234, "successCount": 228, "totalTokens": 1245000, "responseCost": 3.45, "durationTotal": 548000, "lastSeen": "2024-03-20T14:00:00.000Z", "displayName": "张律师", "role": "user", "identifier": "lawyer@example.com", "successRate": 0.974, "averageDurationMs": 2340 }
  ],
  "recent": [ /* RecentUsageItem[] */ ]
}
```

### GET /api/admin/users/:id
Admin-only: inspect a specific user's usage. Requires `admin` role.

```typescript
// Query: ?days=30 (optional, default 30)

// Response 200: UserInspector
{
  "user": { /* UserProfile */ },
  "summary": { /* DashboardSummary */ },
  "daily": [ /* DailyUsagePoint[] */ ],
  "modelMix": [ /* ModelMixItem[] */ ],
  "providerMix": [ /* ProviderMixItem[] */ ],
  "recent": [ /* RecentUsageItem[] */ ]
}
```

---

## 13. System APIs

### GET /api/health
System health check. Returns status of all backend services. **No auth required.**

```typescript
// Response 200: HealthSnapshot
{
  "ok": true,
  "checkedAt": "2024-03-20T14:00:00.000Z",
  "services": [
    { "name": "api-gateway", "state": "healthy", "detail": "Public HTTP boundary is reachable." },
    { "name": "agent-orchestrator", "state": "healthy", "detail": "Private TCP microservice is responding." },
    { "name": "litellm-gateway", "state": "healthy", "detail": "LiteLLM gateway is responding." }
  ],
  "modelStatuses": {
    "legal-supervisor": { "ok": true, "label": "Legal Supervisor", "error": "" },
    "legal-research": { "ok": true, "label": "Legal Research", "error": "" },
    "legal-drafting": { "ok": null, "label": "Legal Drafting", "error": "Not tested" },
    "legal-review": { "ok": true, "label": "Legal Review", "error": "" },
    "legal-vision": { "ok": true, "label": "Legal Vision", "error": "" },
    "legal-embedding": { "ok": true, "label": "Legal Embedding", "error": "" }
  }
}
```

**Service states:** `"healthy"` | `"degraded"` | `"offline"` | `"unknown"`

### GET /api/meta
Application metadata. **No auth required.**

```typescript
// Response 200: AppMeta
{
  "name": "FlowMind",
  "stage": "development",
  "frontendApp": "frontend/web",
  "backendApp": "backend/services/api-gateway",
  "deploymentTarget": "Vercel + private Node services",
  "storageMode": "mongodb",
  "allowRegistration": true,
  "proxyBaseUrlConfigured": true
}
```

### GET /api/models
List available AI models. **No auth required.**

```typescript
// Response 200
{
  "models": [
    {
      "id": "legal-supervisor",
      "label": "Legal Supervisor",
      "provider": "Google",
      "description": "Strongest reasoning model used for planning, decomposition, and high-level synthesis.",
      "supportsImage": false,
      "supportsSearch": true
    },
    {
      "id": "legal-research",
      "label": "Legal Research",
      "provider": "DeepSeek",
      "description": "Fast model with search or tool support for retrieval-guided reasoning.",
      "supportsImage": false,
      "supportsSearch": true
    },
    {
      "id": "legal-drafting",
      "label": "Legal Drafting",
      "provider": "Local",
      "description": "Legal fine-tuned model for structured drafting and style alignment.",
      "supportsImage": false,
      "supportsSearch": false
    },
    {
      "id": "legal-review",
      "label": "Legal Review",
      "provider": "DeepSeek",
      "description": "Accuracy-focused review model for consistency and citation checking.",
      "supportsImage": false,
      "supportsSearch": false
    },
    {
      "id": "legal-vision",
      "label": "Legal Vision",
      "provider": "Google",
      "description": "Multimodal model for images, scans, screenshots, or evidence attachments.",
      "supportsImage": true,
      "supportsSearch": false
    },
    {
      "id": "legal-embedding",
      "label": "Legal Embedding",
      "provider": "OpenAI",
      "description": "Embedding model for laws, cases, and patent documents.",
      "supportsImage": false,
      "supportsSearch": false
    }
  ]
}
```

### GET /api/agent/capabilities
List agent capabilities. **No auth required.**

```typescript
// Response 200
{
  "capabilities": [
    {
      "id": "legal-research",
      "label": "Legal Research",
      "outcome": "Search and analyze laws, cases, and patents"
    },
    {
      "id": "oa-reply",
      "label": "OA Reply Generation",
      "outcome": "Generate Office Action reply drafts"
    },
    {
      "id": "document-translation",
      "label": "Document Translation",
      "outcome": "Translate patent documents with terminology glossary"
    }
  ]
}
```

### POST /api/agent/plan
Generate an execution plan for a goal. **No auth required.**

```typescript
// Request
{ "goal": "Answer the OA notice for patent CN202310123456" }

// Response 200: AgentPlan
{
  "goal": "Answer the OA notice for patent CN202310123456",
  "summary": "Multi-step plan to analyze and respond to the Office Action",
  "steps": [
    {
      "id": "step_1",
      "title": "Parse OA Notice",
      "owner": "agent",
      "detail": "Extract individual objections from the OA document"
    },
    {
      "id": "step_2",
      "title": "Research Prior Art",
      "owner": "agent",
      "detail": "Search patent database for relevant prior art references"
    },
    {
      "id": "step_3",
      "title": "Draft Response",
      "owner": "agent",
      "detail": "Generate point-by-point response to each objection"
    },
    {
      "id": "step_4",
      "title": "Human Review",
      "owner": "frontend",
      "detail": "Present draft for lawyer review and editing"
    }
  ]
}
```

---

## 14. TypeScript Data Models

All shared types are defined in `@flowmind/contracts` package (`packages/contracts/src/index.ts`).

```typescript
// --- Auth & User ---
type UserRole = "admin" | "lawyer" | "user" | "viewer";

interface UserProfile {
  id: string;
  displayName: string;
  email: string;
  phone: string;
  role: UserRole;
  orgId: string;
  createdAt: string;
  lastLoginAt: string | null;
}

interface SessionPayload {
  user: UserProfile | null;
  storageMode: "mongodb";
}

// --- Case Management ---
interface StoredCase {
  id: string;
  orgId: string;
  lawyerId: string;
  title: string;
  patentNo?: string;
  status: "draft" | "active" | "open" | "closed" | "archived";
  createdAt: string;
  updatedAt: string;
}

interface StoredSession {
  id: string;
  caseId: string;
  lawyerId: string;
  threadId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  createdAt: string;
}

// --- Documents ---
interface StoredDocument {
  id: string;
  caseId: string;
  lawyerId: string;
  parentDocId?: string;
  chainRole?: "root" | "node" | "leaf";
  type?: "patent_app" | "oa_notice" | "oa_reply" | "translation" | string;
  parseStatus?: "pending" | "processing" | "completed" | "failed";
  reviewStatus?: "pending" | "approved" | "rejected";
  filename: string;
  mimeType: string;
  storagePath: string;
  sizeBytes: number;
  uploadedAt: string;
  geminiFileUri?: string;
}

interface StoredOAOpinion {
  id: string;
  documentId: string;
  opinionType: "novelty" | "inventive_step" | "clarity" | "formal" | string;
  claimNo: string;
  coreIssue: string;
}

interface StoredTranslation {
  id: string;
  documentId: string;
  srcLang: string;
  tgtLang: string;
  sections: Array<{ id: string; source: string; target: string; status?: string }>;
  version: number;
}

// --- Terminology ---
interface StoredTerm {
  id: string;
  orgId: string;
  zh: string;
  en: string;
  domain: string;
  source: "system" | "import" | "manual";
}

// --- Chat ---
interface ChatRequest {
  model: string;
  prompt: string;
  useWebSearch?: boolean;
  imageDataUrl?: string;
  imageDetail?: string;
}

interface ChatResponse {
  ok: boolean;
  model?: string;
  provider?: string;
  durationMs: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  responseCost: number;
  text?: string;
  error?: string;
}

// --- System ---
type ServiceState = "healthy" | "degraded" | "offline" | "unknown";

interface AppMeta {
  name: string;
  stage: string;
  frontendApp: string;
  backendApp: string;
  deploymentTarget: string;
  storageMode: "mongodb";
  allowRegistration: boolean;
  proxyBaseUrlConfigured: boolean;
}

interface LlmModel {
  id: string;
  label: string;
  provider: string;
  description: string;
  supportsImage: boolean;
  supportsSearch: boolean;
}

interface HealthSnapshot {
  ok: boolean;
  checkedAt: string;
  services: Array<{ name: string; state: ServiceState; detail: string }>;
  modelStatuses: Record<string, { ok: boolean | null; label: string; error: string }>;
}

// --- Agent ---
interface AgentCapability {
  id: string;
  label: string;
  outcome: string;
}

interface AgentPlan {
  goal: string;
  summary: string;
  steps: Array<{
    id: string;
    title: string;
    owner: "frontend" | "gateway" | "agent" | "shared";
    detail: string;
  }>;
}
```

---

## 15. Error Handling

| Scenario | HTTP/SSE | UI behavior |
|---|---|---|
| Not authenticated | HTTP 401 | Redirect to login page |
| Forbidden (wrong role) | HTTP 403 | Show "Access denied" message |
| Validation error | HTTP 400 | Show inline field error |
| Resource not found | HTTP 404 | Show "Not found" page |
| Qdrant offline / search fails | SSE `agent_status` with `status: "error"` | Red banner: show `message` |
| LLM timeout (>180s) | SSE `agent_status` with `status: "error"` | Same |
| User aborts stream | `abort()` called | `isStreaming = false`, panels keep last state |
| Missing query param `q` | HTTP 400 before stream opens | Inline input field error |
| Agent orchestrator unreachable | SSE `agent_status` with `agent: "system"` | Show degraded mode banner |
| Document processing failed | `parseStatus: "failed"` on document | Show retry option in document list |

---

## 16. Rules & Conventions

### Authentication
- **Cookie-based auth only.** Authentication uses HttpOnly cookie `flowmind_session` (JWT). **NOT** Bearer token.
- Always include `credentials: "include"` in fetch requests.
- Check `GET /api/session` on app load to determine auth state.
- On 401 response, redirect to login page.
- `next.config.ts` sets `basePath: "/workbench"`. Paths passed to Next Router must not include that prefix because the router adds it automatically; browser-level `window.location` redirects must include it. Use `normalizeNextRouterPath` and `withAppBasePath` from `src/lib/app-paths.ts` instead of concatenating `/workbench` manually.
- A temporary Next redirect maps stale `/workbench/workbench...` URLs back to `/workbench...`, so existing tabs and bookmarks recover instead of rendering the 404 page.

### SSE Streaming
- **No regex on SSE text.** Route purely by `event.type`.
- **No polling.** Use `vfs_update` events to update panels in real-time.
- **One `EventSource` per session.** `useAgentStream` enforces this via `AbortController`.
- Always close the EventSource on `done` event.

### Data Isolation
- All data is tenant-isolated by `orgId`. The backend enforces this automatically.
- Users can only see their own cases, sessions, documents, and terms.
- Admin users can see all users' dashboard data via admin endpoints.

### Next.js BFF Proxy
- The Next.js proxy at `/api/[...path]/route.ts` transparently forwards all requests to `api-gateway:4300`.
- SSE streams are forwarded including the `content-type: text/event-stream` header.
- Cookies are forwarded automatically.

### ID Format Convention
All entity IDs follow the pattern `{prefix}_{uuid}`:
- `user_` — User IDs
- `case_` — Case IDs
- `session_` — Session IDs
- `msg_` — Message IDs
- `doc_` — Document IDs
- `term_` — Term IDs
- `thread_` — Agent thread IDs
- `temp_` — Temporary/anonymous case IDs
- `log_` — Usage log IDs

---

## 17. UI Component Architecture

### Dashboard-First Workbench Shell (`frontend/web/src/app/page.tsx`)

The root authenticated app opens on a dashboard instead of a chat-first workbench. The dashboard summarizes real Mongo-backed cases, active sessions, file filing status, and pending matter status. It must not use the separate model-usage dashboard's request/success metrics as legal-workflow completion statistics. The top navigation exposes Dashboard, Case library, File center, and Knowledge base.

Opening a case switches to the legal workbench. The workbench keeps the existing FlowMind visual tokens, but its interaction model is now:

```
WorkbenchPage
  |-- <header class="fm-topbar">        top navigation + version + user menu
  |-- dashboard / case library / file center / knowledge surfaces
  `-- case workspace
      |-- <CaseLeftPanel>              structured matter menu: info, files, sessions, artifacts, timeline, tasks
      |-- <ArtifactsPanel> or home     document/canvas workspace in the center column
      `-- <ChatColumn>                 AI interaction history and input in the right column
```

`useAgentStream` remains the only frontend stream entrypoint. Chat submissions still call `GET /api/v1/legal/stream` through the frontend `/api/...` proxy and api-gateway; the browser must not call agent-orchestrator directly.

`ArtifactsPanel` no longer appears as a right-side slide-out. Translation canvas, OA canvas, VFS history restore, paragraph edit saving, and export actions are preserved, but the active canvas is rendered as the center workspace. Its header is a single compact row for document/source tabs, export, compare/expand, and close; the old whole-document raw Markdown `预览 / 编辑 / Diff` modes are removed. The artifacts tab and the center home list historical `canvasContent` messages and reopen them through the same VFS hydration path. When there is no active canvas, the center workspace shows case context, files, generated documents, and workflow steps.

The left `文件` list is also navigation for the center workspace. Selecting a source document opens an authenticated preview in the center column: PDF and images use the owned raw-file endpoint, while text/office formats use the cached-text endpoint. Selecting a generated artifact opens the corresponding stable artifact id rather than whichever canvas tab happened to be active. Repeated VFS snapshots with the same artifact id are collapsed to the newest version, so progressive OA updates do not create duplicate `OA reply` entries.

When a user sends a request while a historical source document is open in the center preview, the workbench reattaches exactly that document as `storage://caseId/docId`. The URI keeps the document's original storage-owner `caseId`, while the persistent task remains attached to the current workspace case. A newly uploaded file in the same turn takes precedence, so translation never silently widens to other historical case files.

The dashboard cards open a case picker for OA drafting or translation, while the floating assistant handles ordinary Q&A and attachments in its compact drawer. Its primary escalation action is labelled `新建案件/事务` and creates a blank case before opening that case's workbench; it does not route through the case-library list. Selecting an existing case is navigation only: it enters the case workspace without creating a session or submitting a generated prompt. The user reviews the case files and explicitly sends the real delivery instruction from the workbench composer. Switching cases still aborts and clears the previous case session first so a later request cannot be appended to another matter's thread.

The file center loads the authenticated user's deduplicated document catalog through `GET /api/v1/documents`. Byte-identical logical records are one row with `linkedCaseIds`; legacy `temp_*` documents remain in a stable "待归档" section and can be linked with `PATCH /api/v1/documents/:docId/case`. The link writes `workspaceCaseId` and preserves the original `caseId`, so VFS history and historical `storage://` references continue to work. Only the first load can show a directory placeholder. Subsequent catalog/deep-processing polls reconcile row objects in place and expose row-level progress without flashing the whole list.

The Knowledge base navigation opens the patent translation dictionary directly. Only `TerminologyPanel` remains in the user-facing knowledge surface; old class-case, patent-reference, quick-ask, and RAG-health management panels were removed from the frontend. This does not remove backend retrieval tools used autonomously by the legal Agent.

The first structured case fields are already persisted from the existing patent/OA LLM extraction responses. The timeline tab exposes an application-styled calendar for `filingDate` and `oaIssueDate` and saves them through the case timeline PATCH endpoint; it must not fall back to the browser's platform-specific native date popup. Further task hints or workflow-state extraction must continue to be added through prompts in `backend/services/agent-orchestrator/src/legal/prompts.ts`; do not implement natural-language routing or extraction with frontend regex or hard-coded prompt matching.

The `案件信息` tab is document-aware rather than patent-only. Patent rows are shown only when the case or a verified document field indicates a patent matter. Every classified document may instead contribute its natural `category`, `summary`, up to four `keyContent` items, flexible `additionalFields`, and review note. Full-document extraction may replace the same document's earlier lightweight catalog summary on the case, while unrelated or human-edited case summaries remain untouched. The center home also prefers the best full-document summary before an older case placeholder summary.

Intent classification is conversation-aware without replaying every document body. Each Mongo session keeps a compact `workflowContext` (`activeIntent`, `lastIntent`, canvas intent, and artifact titles). The classifier receives at most the six newest cleaned dialogue turns, the current workflow state, canvas artifact identity/size metadata, and current-versus-previous document names. Stateful turns use a bidirectional LLM review so the second pass can both recover a real continuation and reject stale-workflow over-routing. A successfully published translation clears `activeIntent` while retaining its Canvas identity; a bare acknowledgement, approval, or post-completion question stays ordinary chat even when previous documents remain available, and therefore emits no new `canvas_intent`, file parse, or `__DRAFT_READY__` artifact. The LLM router has a separate `document_drafting` decision for explicit non-OA deliverables: only that route receives the Canvas writer, while `other` receives read/search tools only and a completed-output acknowledgement is answered directly without reopening workspace files. Short follow-ups such as “按这个继续” can still inherit a pending OA strategy when the conversation clearly asks to advance it.

Canvas bodies and persisted `__VFS_FILES__` payloads are excluded from classifier history. Inline document text has a combined 120,000-character gateway budget; ordinary follow-up turns receive document identities and canvas metadata and can call `read_document_section` to fetch focused excerpts from an authenticated session's available documents. Full historical document hydration is reserved for OA strategy/drafting, where cross-document legal reasoning needs it. Translation continues to scope source documents to the current upload by default.

### ChatColumn (`components/agent/chat-column.tsx`)

Handles all user interaction. Consumes `useAgentStream` state to display inline thinking traces.

| Feature | Implementation |
|---|---|
| Drag & drop file upload | `onDragEnter` / `onDrop` on `.input-bar` div |
| Auto-resize textarea | `scrollHeight` recalc on every `onChange` |
| Message bubbles | `.msg-row.user` / `.msg-row.assistant` with animation |
| AI Thinking Bubble | `.thinking-bubble` with animated bouncing dots — shows during `isStreaming` before any `directReply` or `draft` content arrives (GPT-style UX) |
| Inline thinking trace | `<ThinkingTrace>` collapsible (default collapsed) — shows step tracker + deduplicated tool call summary |
| Streaming reply | Shows `directReply` with typewriter caret during `isStreaming` (not limited to `agentStatus === "assistant"` — works after draft too) |
| Empty stream guard | Backend now surfaces an error event if the LLM returns no text and no tool calls, rather than silently completing with only `done` |
| Empty state | Workbench `<EmptyState>` shows only the OA and patent-translation suggestion cards plus one translation drop zone. The translation shortcut fills `请你帮我翻译一下这个文件`; the former `新建 / 继续案件` shortcut is not shown. The compact global assistant shows neither delivery shortcuts nor the translation card. |
| Translation drop zone (workbench only) | Drop files onto the workbench translation card → upload + submit the translation request via `onTranslationDrop`. The compact assistant uses the normal attachment composer and requires an explicit send action. |

The live execution trace is shown only before visible reply text starts. Routine chat that contains only `intent_classifying`, `business_processing`, and `reply_generation` uses one lightweight `正在回复` status and stores no user-facing technical trace. File parsing, translation, OA planning, tool calls, and attention/error outcomes keep the detailed trace. This is a presentation rule only and does not change intent classification or backend execution. When a reply completes, its substantive processing/tool snapshot is attached to that assistant message and rendered as that message's collapsible historical trace; a later turn never replaces it and no stale “处理中” block remains below completed answer text.

For canvas-producing turns, the completed assistant reply (and its trace snapshot) is inserted before the `__DRAFT_READY__` card. The visible order is therefore execution trace → substantive completion summary → `文档已就绪`, never a ready card floating above the run that created it. Translation completion summaries receive `translation_report.json`, which contains bounded section and representative segment evidence, so the LLM can describe actual content without injecting the entire long canvas into chat context.

**ThinkingTrace** defaults to collapsed. Tool calls are deduplicated by name — shows `search_laws ×3 ✓` instead of 3 separate rows. Expands on click to show step tracker + tool summary.

**Tool call row format** (deduplicated from `tool_execution` SSE events):
```
search_laws        ×2  ✓  680ms
write_file              ✓  running
translate_document      ✓  1820ms
```

### ArtifactsPanel (`components/agent/artifacts-panel.tsx`)

Standard drafting canvases use two tabs:

| Tab | Content | Source Data |
|---|---|---|
| `Document` | Full draft with typewriter caret, copy + export buttons | `state.draft`, `state.vfsFiles["draft.txt"]`, or OA files |
| `Sources (N)` / `原文内容` | Original uploaded document text for translation/OA, otherwise reference citations | `sourceDocText`, `state.vfsFiles["source.txt"]`, then `state.vfsFiles["facts.txt"]` |

Translation canvases replace those ambiguous labels with four explicit view tabs when exact page layout is available: `版式还原`, `原译对照`, `原文`, and `译文`; translations without layout metadata show the latter three. Every view renders from the same aligned segment model. `原译对照` shows both synchronized text panes, while `原文` and `译文` show a single full-width pane. `版式还原` keeps the immutable source page on the left and renders the target blocks in flowing document structure on the right, so target text is never clipped to the OCR source-box height. Verified two-column prose pages render as two target columns in a wide/expanded canvas and collapse to the same column-major reading order when the target page becomes narrow; expanding a layout-backed translation opens `版式还原` rather than flattening it back to text compare. Document-wide prose/list baselines normalize a whole-page OCR x-offset while preserving smaller nested-list offsets, so one claims page cannot acquire a different left margin from adjacent claims pages. Translated header/footer lanes receive a larger minimum width and height so expanded Latin text wraps above the page edge instead of being clipped. Clicking a source-page hotspot selects and scrolls to the matching target segment; the matching source and target blocks share the active state. Clicking the selected target block again opens the same Tiptap paragraph editor used by `原译对照`, and edit persistence, AI paragraph revision, terminology highlighting, edit-to-glossary extraction, candidate editing, and glossary saving all reuse the same segment-index path. The Canvas/AI boundary is a 6 px keyboard-accessible drag handle, and the chosen AI width remains stored in `flowmind_ai_panel_width`.

In dual view, source and target blocks with the same segment index share the larger measured row height, preserving top alignment even when the translation wraps to more lines. Translations with 200 or more segments use one paired virtualized scroll surface with measured dynamic rows and viewport overscan, so only visible source/target pairs mount; do not attach observers or Markdown trees for the complete document. Paragraph/list browser margins are reset inside each block, body line-height is compact, and the inter-segment gap remains small. OCR physical line wraps are joined within one Markdown paragraph; an unfinished bullet followed by its OCR continuation stays one `list_item`. Canonical `<§§FM_PAGE:n§§>` markers remain metadata only. Legacy nested `[VISION_PAGE:n]` labels and model-added wrappers such as `提取正文` / `Extract Body Text` are removed before segmentation. Historical VFS checkpoints receive the same cleanup and list-continuation merge in the frontend, so reopening an old canvas does not require rerunning the translation. Terminal task replay omits duplicate `source.txt` / `draft.txt` when structured segment checkpoints exist.

The AI panel's canvas-ready card uses a stacked responsive layout inside the narrow resizable column, keeping its title and helper copy horizontal and giving the `打开画布` action a full-width row.

`segments.json` entries preserve document structure as metadata. Markdown heading markers are not part of `source`; legacy checkpoints that still contain leading markers are normalized by the frontend before rendering:

Exact OCR uses Markdown headings only for real document sections, never to imitate font size or represent page headers, field values, addresses, and visual line wraps. The segmented translator receives `type` / `headingLevel` separately and returns heading text without adding a `#` marker.

```typescript
type TranslationSegmentMeta = {
  id: string;
  order: number;
  type: "heading" | "paragraph" | "list_item" | "table_row";
  source?: string;
  pageNumber?: number;
  headingLevel?: number;
  listKind?: "ordered" | "unordered" | "chinese_ordered";
  tableRowIndex?: number;
};
```

OA drafting uses a single backend tool contract that writes a structured artifact set to `canvas_artifacts.json`; legacy dual-file bindings are still persisted for export and history compatibility:
- `opinion_response.txt` → `意见陈述书`
- `claims_amendment.txt` → `权利要求修改稿`
The visible OA canvas renders the dynamic formal-deliverable artifacts first. The common visible set is `意见陈述书` and optional `权利要求书替换页`. Modification comparison tables are injected into the `意见陈述书` content, usually under `修改概览` / `修改依据说明`, rather than being emitted as a standalone comparison-table artifact.
For OA canvas rendering, `strategy_memo` / compliance artifacts remain in `canvas_artifacts.json` for history replay and diagnostics, but they are not rendered as full document tabs. The frontend surfaces the same content as a compact compliance/self-check entry in the run log and in the live processing status area, while the visible OA tabs stay focused on formal deliverables. The run log is user-facing: it must aggregate raw SSE `agent_status`, `processing_stage`, and `tool_execution` events into friendly stages, and must not show internal names such as `system`, `draft_oa_reply`, `orchestrator`, `geminiFileRefs`, or raw Stage numbers.
Only true OA / Office Action reply workflows should use the OA two-tab canvas. General patent Q&A, claim explanation, prior-art search, summaries, and ordinary drafting remain normal document canvases unless the backend emits `oa_drafting`.

Before formal OA canvas drafting, the gateway reads every current attachment through the fast content-extraction/file-API path, computes a content hash, and builds a per-file content index plus an explicit coverage manifest. OA must not start translation-only per-page structural OCR. It does not apply the ordinary chat front truncation to OA context. Large downstream stages may use bounded retrieval, but the complete indexed attachment text remains available to `read_document_section` by document, page, section, or keyword when the fast extraction exposes those ranges. File reading, Stage 0, and RAG each report `success | degraded | failed`; fixed fallback content must never be represented as success. RAG success additionally requires configured collection coverage, relevant scored hits, and source/version/locator provenance; transport connectivity alone is insufficient.

Stage 0 returns a structured reasoning report containing application/notice/deadline evidence, current claim version, file coverage, and a `权利要求—驳回点—证据—答复—修改—说明书依据` response matrix. Each matrix evidence item is `{ docId, filename, pageNumber|sectionId, quote }`; the gateway validates that its page/section exists and that the continuous quote occurs in that indexed source range. Original notice facts and calculated deadlines are separate: a derived deadline must store its input date/evidence, rule id/version/text, steps, and calculation timestamp. Strategy-card clicks submit the selected option as a `json:oa_selected_option` block. Drafting receives the Stage 0 report, retrieval results, full or indexed source evidence, and history context.

After the initial opinion and optional claim-amendment stages, deterministic quality validation checks response-matrix coverage, indexed citation accuracy, current claim version, application/notice/deadline facts, item-by-item response coverage, no-new-matter risk, replacement pages, amendment comparison, and prose/evidence structure. A failed check carries concrete feedback into a full revision attempt. The 6000-character OA target is advisory only; facts, evidence, item-by-item response, and amendment basis are hard checks. When retries reach the configured limit, or file read/Stage 0/RAG is degraded, artifacts and the durable task become `review_required`; the UI must not label them complete. Progressive OA drafting opens and updates stable artifact ids:
- after Stage 0, emit `canvas_intent: "oa_drafting"` plus a `canvas_artifacts.json` snapshot containing a streaming `意见陈述书` tab, even if `content` is still empty;
- while the opinion and claims calls run, emit `canvas_artifact_chunk` into stable `oa_opinion` and `oa_claims` ids so visible canvas text appears incrementally rather than waiting for the final VFS bundle;
- the quality gate may revise only defects inside the generated body (for example code fences or a missing claim-amendment basis), with one background revision by default. Missing application metadata, deadline evidence, claim-version evidence, or other upstream verification remains a review item and must not trigger a whole-document rewrite. During a repairable revision, the current opinion remains visible and the completed revision replaces it once through the final VFS snapshot;
- after the opinion call, update that same tab with the complete formal prose and add a streaming `权利要求书替换页` tab;
- after the claim-amendment call, mark available formal artifacts complete and write the compliance/self-check metadata.
For diagnostics and historical canvas replay, OA drafting persists `oa_stage0_reasoning_report.json`, `oa_evidence_validation.json`, `oa_stage0_context.json`, `oa_response_matrix.json`, `oa_case_validation.json`, `oa_claim_amendment_plan.json`, `oa_quality_input_N.json`, `oa_quality_revision_N.json`, and `oa_final_quality_review.json` in hidden VFS metadata alongside `canvas_artifacts.json`; these files are not rendered as user-facing tabs. Translation QA persists `translation_qa_versions.json` and `translation_review_items.json`, so the canvas can show version differences and unresolved human-review items.

OA and translation paragraph actions are click-activated, not hover-activated:
- The first click selects and aligns the paragraph and shows `询问 AI` plus `编辑`; a second click enters the Tiptap paragraph editor.
- `询问 AI` pins the paragraph above the right-side composer and never submits automatically. Sending moves the reference card onto that user message and clears the composer chip, so the next turn does not accidentally reuse stale paragraph context.
- The submitted legal-stream query carries structured paragraph context and the persisted user message stores the same object in `metadata.canvasContext`. The LLM decides whether this is ordinary discussion or `canvas_paragraph_revision`; ordinary questions may answer from the paragraph, call `read_canvas_draft`, or use `read_document_section` to fetch a relevant original file on demand.
- A revision renders the current paragraph as a red strike-through block and the proposed replacement as a green block with `保留原文 / 接受修改`. Accept uses the existing canvas/VFS save path; reject leaves all persisted files unchanged.
- OA `星标` remains local UI state and does not call the agent.

Historical canvas restore may include hidden assistant-message metadata:
- `__DRAFT_READY__`
- `__DOC_ID__:<id>`
- `__INTENT__:<translation|oa_drafting|document_drafting>`
- `__VFS_REF__:<payloadId>`
- `__VFS_FILES__:<base64-json>`

`__VFS_FILES__` is a legacy inline format only. New writes use `__VFS_REF__`; history reads migrate old messages and the lazy Canvas endpoint returns the resolved file map. These markers are persistence-only and must never be rendered in normal chat text.
If the live stream state has been reset by a later non-canvas chat turn, `WorkbenchPage` falls back to the latest historical message that carries `canvasContent` so the canvas panel opens with the last valid artifact instead of an empty shell.
When the user edits a translation or OA paragraph, or accepts an AI paragraph diff, the frontend PATCHes the persisted canvas bundle so history restore keeps the user's changes. Both canvas types use Tiptap paragraph editing; the removed Monaco whole-document path is no longer part of the user experience. Optimistic local canvas state is retained immediately, while persistence requests are serialized to prevent an older edit overwriting a newer one and transient `404 / 409 / 425 / 429 / 5xx` responses receive bounded retry for the message-persistence race. The workbench labels this channel explicitly as `草稿同步中 / 草稿已同步 / 草稿未同步`, and the API gateway updates both session and case timestamps:

```typescript
PATCH /api/v1/sessions/:sessionId/canvas
{
  messageId?: string; // omit to update the latest assistant canvas in the session
  intent: "translation" | "oa_drafting" | "document_drafting";
  draft: string;
  vfsFiles: Record<string, string>;
}
```

**Skeleton loading** renders while `isGenerating && !draft`.

**Export** options:
- Download active canvas content as `.docx` via `POST /api/v1/cases/:caseId/export/docx`
- Download active canvas content as `.pdf` via `POST /api/v1/cases/:caseId/export/pdf`
- For OA, the exported content is the currently selected OA tab, not the fallback `draft`.

### Login Screen (`app/login/page.tsx`)

Two-column layout: brand panel left, auth form right. Tabs between Sign in / Register. Calls:
- `POST /api/auth/login` with `{ identifier, password }`
- `POST /api/auth/register` with `{ displayName, identifier, password }`

On success, `next` is normalized to a router-relative path before `router.replace(...)`. For example, `/workbench` becomes `/`, preventing Next from producing `/workbench/workbench` when it reapplies the configured base path.

Public landing-page CTAs link directly to `/workbench/login?next=/workbench`. The workbench middleware also matches the exact base-path root, so an unauthenticated request to `/workbench` receives a server-side redirect before the dashboard bundle loads; authenticated requests to the login route return to the workbench root.

---

## 18. Terminology Management UI (`app/page.tsx`)

**Layout:** The workbench knowledge route renders the patent translation dictionary as a full-width data table. The legacy knowledge-engine sidebar and its case precedent, patent search, quick ask, and RAG health views are intentionally not exposed in the frontend.

### API Hooks:
- `GET /api/v1/terminology`: Fetches the current user's personal terms.
- `POST /api/v1/terminology`: Adds a single term via an inline form row.
- `POST /api/v1/terminology/bulk`: Saves multiple user-confirmed translation terms.
- `POST /api/v1/terminology/extract-edit`: Extracts candidate glossary pairs from one edited translation paragraph.
- `POST /api/v1/terminology/import`: Uploads base64 encoded Excel via drag-and-drop.
- `DELETE /api/v1/terminology/:id`: Deletes a term.

### Component Structure:
- `KnowledgeFullView`: Workbench-level heading and terminology surface.
- `TerminologyPanel`: Searchable, progressively rendered table showing `zh`, `en`, `ja`, `ko`, `domain`, and `source`; it also owns add/delete, import, and export actions. Machine provenance is translated into short user-facing copy (`source_preflight` → `翻译前确认`, `translation`/`translation_edit` → `译文修改确认`, `manual` → `手动添加`, `import` → `批量导入`, `system` → `系统内置`). Legacy `patent` and `translation` domains display as `专利通用` and `翻译通用`.

After authentication, the workbench preloads `GET /api/v1/terminology` into the shared terminology store. `TerminologyPanel` and every translation `ArtifactsPanel` consume that same snapshot, so opening the knowledge surface does not trigger a second loading phase and a newly opened translation canvas can immediately display the real glossary count.

### T1C Translation Edit-to-Glossary Flow (in `ArtifactsPanel`)
When `canvasIntent === "translation"`, the dual-pane translation view supports paragraph editing and personal glossary capture:
- Target paragraphs enter `contentEditable` mode on click. The original source paragraph is highlighted and remains read-only.
- On edit start, the frontend stores an `editStart` snapshot. On blur, it computes word-level diffs against the paragraph's first unsaved baseline so multiple edits in the same paragraph stay visible together.
- Edited translation text is lifted back to `WorkbenchPage` as updated `draft.txt` / `draft_segments.json` state, so closing and reopening the canvas in the same session preserves the user's paragraph edits.
- The same edit is persisted via `PATCH /api/v1/sessions/:sessionId/canvas`, so returning to the session history restores the edited canvas instead of the original generated draft.
- Before a detected terminology change is saved to the personal glossary, the frontend may apply that pending term choice across the current translation canvas wherever the matching source term appears and the old target wording is still present. This is local to the current canvas until the user confirms saving terms.
- Once a translation canvas has finished loading translated text, the "原文译文对照" expand button is highlighted with the theme color to make the side-by-side view more discoverable.
- Glossary persistence defaults to manual mode. The highlighted `保存到词库` action writes detected candidates only when the user confirms. `术语自动保存` is an explicit off-by-default toggle; when enabled, completed candidates are written automatically and every manual glossary-save action is disabled/greyed. Glossary API failures are shown as glossary failures and never reuse the separate canvas-draft synchronization status.
- If a meaningful diff is found, the frontend calls `POST /api/v1/terminology/extract-edit` with the source paragraph, baseline target, revised target, and all current diff hunks. The same model response classifies each candidate by the term's semantic field (for example `计算机通信`, `生物医药`, `机械工程`, or `法律程序`); it must not stamp every term with the document type `patent`.
- A lightweight badge appears below the paragraph. Expanding it shows extracted `zh` / `en` term candidates. The extractor is conservative: when the source term cannot be pinpointed, it returns no candidate instead of mapping the edit to a whole source sentence.
- The suggestion popover closes when the user clicks outside it. Empty candidate copy distinguishes "no source term could be matched" from style-only edits.
- Confirming a candidate writes its model-classified domain to the authenticated user's glossary via `POST /api/v1/terminology/bulk`. Rejecting a candidate removes it from the pending Canvas state; it is never written to the glossary. The paragraph receives a thin side marker after a term is saved.
- The translation toolbar keeps export controls on the left and places "保存术语" on the right side of the canvas. The bottom status bar marks the glossary as enabled when translation terms are loaded.
- Future translations for the same user receive these terms through `promptContext.translationTerminology`. The current user request has priority over glossary guidance; glossary injection and target-side underlines are scoped by source matches, and English terms are matched by word boundaries, so a term such as `way` does not apply inside `always` or in unrelated paragraphs.
- Returning from the knowledge engine to chat history must not duplicate the latest assistant reply or draft-ready card; the chat column treats completed replies as idempotent across remounts.

```typescript
// POST /api/v1/terminology/bulk - save confirmed paragraph terms
{
  terms: Array<{
    zh: string;
    en: string;
    domain?: string; // semantic field, e.g. "计算机通信"
    source: "translation";
  }>;
}
```

---

## 19. Dual-Pane Document Editor (`app/workbench/[caseId]/editor/page.tsx`)

**Layout:** Immersive ~50:50 split full-screen editor mode.

### Data Structure (Draft Tracking)
- `OriginalPane` (Left): Renders source document segment by segment (Read-only).
- `TranslationPane` (Right): Renders editable content blocks aligned vertically with the Original source.

### Features:
1. **Synced Scrolling:** Left and right panes track scroll positions equivalently.
2. **Paragraph-Level Mapping:** Hovering over a paragraph illuminates the corresponding translated block.
3. **Terminology Glow:** Exact matches from `GET /api/v1/terminology` gently glow. Hovering reveals canonical translation.
4. **Header Overlay:** Minimalist top bar with "Back to Workbench" button and progress/save indicators.

### Workbench Information Architecture

- **File Center** is the global file catalog. It lists every owned file, whether linked to a case or still waiting for filing. Opening a linked file's case is an explicit secondary action; a file row is not itself a case workspace.
- **Case Library** is the case-cluster catalog. Each case aggregates its related files, conversations, artifacts, deadlines, and workflow state.
- **Case artifacts** include only completed user-facing documents with real body content. Empty pipeline placeholders and internal compliance/strategy notes are not counted or shown; legacy records are upgraded by the versioned artifact migration outside the user request path.
- Opening an archived case artifact must hydrate the persisted canvas for its exact `messageId` and select its `artifactId`; loading the containing session alone is insufficient, especially for historical OA and multi-document translation canvases. The selected persisted artifact uses its own stored VFS snapshot and must not be overwritten by the active task's empty or partial live VFS. When a terminal `failed` or `cancelled` event arrives, any still-running visible file-reading or business-processing stage must close as an error/cancelled state instead of continuing to spin.
- **Case Workspace** remains a three-surface interaction on desktop: case navigation and file tree on the left, source/artifact canvas in the middle, and AI conversation on the right.
- File and case list endpoints are read-only. Upload and batch-import commands enqueue lightweight catalog extraction; the Redis-backed worker recovers pending/stale catalog jobs on service startup instead of list views silently creating work.
- Before reconnecting an interrupted SSE task, the frontend must confirm the session ID with `GET /api/v1/legal/sessions/active`. `GET /api/v1/sessions` can include a short-lived MongoDB concurrency lease and must not by itself trigger reconnection.

---

## 20. Complete API Route Summary

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/auth/register` | No | Register new user |
| `POST` | `/api/auth/login` | No | Login (sets cookie) |
| `POST` | `/api/auth/logout` | Yes | Logout (clears cookie) |
| `GET` | `/api/session` | No | Get current session |
| `GET` | `/api/v1/legal/stream` | Yes | SSE legal agent stream |
| `POST` | `/api/v1/legal/tasks` | Yes | Idempotently create a durable translation/OA task |
| `GET` | `/api/v1/legal/tasks` | Yes | List the current user's durable workflow tasks |
| `GET` | `/api/v1/legal/tasks/:taskId` | Yes | Get task status, stages, outcome, and audit |
| `GET` | `/api/v1/legal/tasks/:taskId/events` | Yes | Start or reconnect persistent task SSE |
| `GET` | `/api/v1/legal/tasks/:taskId/history` | Yes | Replay persisted task events |
| `POST` | `/api/v1/legal/tasks/:taskId/retry` | Yes | Retry a retryable/failed durable task |
| `POST` | `/api/v1/legal/tasks/:taskId/cancel` | Yes | Explicitly cancel a durable task |
| `POST` | `/api/v1/legal/tasks/:taskId/terminology` | Yes | Confirm/edit terminology preflight and resume the same task |
| `GET` | `/api/v1/legal/sessions/active` | Yes | List process-local streams plus latest persisted task status by session |
| `POST` | `/api/v1/cases` | Yes | Create case |
| `GET` | `/api/v1/cases` | Yes | List cases |
| `GET` | `/api/v1/cases/:caseId` | Yes | Get case |
| `POST` | `/api/v1/cases/:caseId/sessions` | Yes | Create session |
| `GET` | `/api/v1/cases/:caseId/sessions` | Yes | List sessions for case |
| `GET` | `/api/v1/sessions` | Yes | List all sessions |
| `GET` | `/api/v1/sessions/:sessionId/messages` | Yes | Get messages |
| `GET` | `/api/v1/sessions/:sessionId/canvas/:messageId` | Yes | Lazily load the independently stored Canvas VFS payload |
| `POST` | `/api/v1/cases/:caseId/documents` | Yes | Upload document (Body: `{ filename, base64Content, intent: 'vectorize' \| 'agent_read' }`) |
| `GET` | `/api/v1/cases/:caseId/documents` | Yes | List documents |
| `GET` | `/api/v1/documents` | Yes | List the current user's document catalog, including legacy unfiled files |
| `PATCH` | `/api/v1/documents/:docId/case` | Yes | Link a user-owned legacy document to a formal case without changing its storage URI |
| `DELETE` | `/api/v1/cases/:caseId/documents/:docId/case-link` | Yes | Remove a document from the current case while keeping it as an unfiled File Center item |
| `GET` | `/api/v1/documents/:docId/text` | Yes | Get owned document cached text and parse readiness for center preview |
| `GET` | `/api/v1/documents/:docId/raw` | Yes | Stream an owned original document for PDF/image preview |
| `POST` | `/api/v1/documents/:docId/catalog` | Yes | Retry lightweight catalog extraction without embedding |
| `POST` | `/api/v1/documents/:docId/deep-parse` | Yes | Start owned lazy full parsing and Qdrant indexing |
| `POST` | `/api/v1/documents/:docId/exact-parse` | Yes | Clear the owned exact cache and queue a fresh full-fidelity extraction for acceptance testing |
| `PATCH` | `/api/v1/documents/:docId/catalog-review` | Yes | Confirm flexible catalog metadata and apply reviewed case fields |
| `DELETE` | `/api/v1/cases/:caseId/documents/:docId` | Yes | Permanently delete the logical document, derived data, and its physical file only when no duplicate record still shares that file |

After case unlinking, permanent deletion uses the returned owner-scoped `caseId` (`unfiled_<userId>`). The gateway accepts only the signed-in user's own unfiled collection; another user's unfiled id is never a valid deletion scope.

| `PATCH` | `/api/v1/cases/:caseId/documents/:docId/status` | Yes | Update review status |
| `GET` | `/api/v1/cases/:caseId/translations` | Yes | List translations |
| `PUT` | `/api/v1/cases/:caseId/translations` | Yes | Save translation edits |
| `POST` | `/api/v1/cases/:caseId/export/docx` | Yes | Export DOCX |
| `POST` | `/api/v1/cases/:caseId/export/pdf` | Yes | Export PDF |
| `GET` | `/api/v1/internal/documents/:docId/text` | No | Internal agent-only cached document text and parse readiness |
| `GET` | `/api/v1/terminology` | Yes | List terms |
| `POST` | `/api/v1/terminology` | Yes | Add term |
| `PATCH` | `/api/v1/terminology/:id` | Yes | Versioned direct edit and preference/conflict resolution |
| `POST` | `/api/v1/terminology/bulk` | Yes | Add multiple personal glossary terms |
| `POST` | `/api/v1/terminology/extract-edit` | Yes | Extract glossary candidates from a paragraph edit |
| `POST` | `/api/v1/terminology/import` | Yes | Import Excel terms |
| `DELETE` | `/api/v1/terminology/:id` | Yes | Delete term |
| `GET` | `/api/v1/terminology/internal` | No | List terms by orgId and userId (agent use) |
| `GET` | `/api/v1/knowledge/search` | Yes | RAG vector search |
| `GET` | `/api/v1/knowledge/health` | Yes | Vector DB health |
| `POST` | `/api/chat` | Yes | Simple single-turn chat |
| `GET` | `/api/me/dashboard` | Yes (user) | User dashboard |
| `GET` | `/api/admin/dashboard` | Yes (admin) | Admin dashboard |
| `GET` | `/api/admin/users/:id` | Yes (admin) | User inspector |
| `GET` | `/api/health` | No | System health |
| `GET` | `/api/meta` | No | App metadata |
| `GET` | `/api/models` | No | Model catalog |
| `GET` | `/api/agent/capabilities` | No | Agent capabilities |
| `POST` | `/api/agent/plan` | No | Generate agent plan |

`GET /api/v1/documents/:docId/text?parseMode=exact` never returns catalog preview state. While exact extraction is running it returns `202`, `ready: false`, `partial: false`, and `sourceScope: "full"`; catalog OCR timeout/failure is not surfaced as an exact extraction failure. Acceptance callers must wait for `partial: false` and `sourceParseMode: "exact"`. A completed exact response may include `extractionAudit` with input-object coverage, failed/skipped IDs, OCR request count, OCR input bytes, and circuit-breaker status.

---

## 21. Workspace titles, artifact summaries, and terminal replay

- `POST /api/v1/cases` accepts `titleSource: "placeholder" | "user"`. A newly created empty workspace uses `"placeholder"`; after the first meaningful request, the model-generated session title may replace only placeholder case titles. A manually edited title remains authoritative.
- Case artifact payloads may include `summary`. Render `title`, the one-sentence `summary`, session/date metadata, and the open action as separate visual fields; do not concatenate them into one truncated title.
- Translation completion reports use `version: 2` and may include an overall `title` plus `documents[].displayTitle`. These display titles are inferred from bounded OCR Markdown evidence (opening rows, headings, and representative segments); `documents[].title` remains the original upload name for provenance only.
- For completed translations, both the artifact index and Canvas navigation prefer `displayTitle`/report `title`. Legacy records without this metadata derive a title from their structured segments or Markdown body and must not fall back to a fixed label such as “译文”.
- Canvas artifact bodies are Markdown contracts. Preserve actual heading, list, table, and paragraph boundaries. Translation checkpoints additionally carry segment `type` and optional `headingLevel`, which remain the primary rendering structure.
- A selected Canvas paragraph revision is an in-place edit of the currently open artifact. While its request is running, the existing Canvas and every non-target paragraph remain mounted and usable; only the selected paragraph shows a local busy indicator. `canvas_paragraph_revision` may echo the stable paragraph `context` so reconnects keep the diff bound to the same `documentId` and `paragraphIndex`.
- Paragraph revision turns never append or bind a new `__DRAFT_READY__` message. Accepting an AI diff and direct human editing both persist through `PATCH /api/v1/sessions/:sessionId/canvas`, updating the existing Canvas message/VFS instead of creating another case artifact.
- OA `review_required` is a conservative legal-delivery state, not synonymous with failed body generation. The UI labels it as a generated draft with lawyer-check items because unresolved content validation, formal requirements, missing source evidence, or degraded dependencies may each require review; backend task outcome details distinguish `revisionReasons` from `reviewReasons`.
- Exact-OCR translation segmentation keeps compact neighbouring layout rows (for example a resume name, role, phone, email, date, and organisation) as separate paragraph segments. Only long physical line wraps are joined back into one logical paragraph.
- Exact extraction and translation preserve semantic Markdown headings plus meaningful bold/italic emphasis. Repeated headers, footers, page numbers, crop marks, line numbers, and corner publication codes are omitted, while meaningful footnotes, superscripts, subscripts, formulas, and figure labels remain.
- The workbench artifact list de-duplicates the same live and persisted artifact by message/artifact identity (with kind/title as the transition fallback), while leaving same-named artifacts from other sessions visible.
- Reconnecting `GET /api/v1/legal/tasks/:taskId/events` after a task has already reached a terminal state replays the persisted task snapshot, Canvas intent/checkpoints, assistant reply, and then `done`. The client must consume these events exactly like a live stream; a terminal snapshot alone is not a complete reply.
- `task_waiting` and `task_retrying` are durable lifecycle signals, not transport failures. The workbench keeps reattaching by `taskId` for as long as the task remains active; only consecutive network failures consume the bounded reconnect budget. A later successful terminal snapshot must clear any error/reconciliation state left by an earlier attempt before the final assistant reply is committed.
- `translation_reconciliation.json` remains an internal completeness and audit artifact. Its pass/fail details are not rendered as an end-user Canvas banner; users see the normalized workflow stage and terminal task state instead.
- For large translations, the workbench refreshes aligned segments from batch-level `draft_segments.json` checkpoints and coalesces same-percentage progress events instead of rerendering the entire segment map for every translated paragraph.
- Translation progress is completeness-based: an incomplete count such as `1469/1472` must remain at `99%`; only `done >= total` may display `100%`. A retryable completeness failure is rendered as an active “正在自动补齐遗漏段落” state with a non-persisted chat placeholder, never as a terminal red failure with an empty assistant column.
- Translation batch planning considers estimated JSON output size as well as input size. Dense figure/text-box rows are split into smaller batches before reaching the provider output ceiling; figure labels extracted as ordinary document text remain in the translation unless the parser has explicit graphic-object provenance.
- A pristine workspace with no sessions, files, or artifacts shows onboarding only. Workflow status and recent-update rows appear after real work exists.
