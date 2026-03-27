# FlowMind Frontend API Contract (frontend.md)

This document is the **single source of truth** for all frontend-backend interactions.
Update this file every time a backend endpoint or SSE event is added or modified.

---

## 1. Architecture Overview

```
Browser
  └── /workbench page
        ├── ChatPanel         (SSE stream consumer - left)
        ├── SourcesPanel      (facts.txt live view - middle)
        └── DraftPanel        (draft.txt typewriter - right)

Next.js BFF (Next.js API Route proxy)
  └── /api/[...path]/route.ts  ← transparent reverse proxy to api-gateway

api-gateway (NestJS, port 4300)
  ├── POST /api/auth/...       ← auth
  ├── POST /api/chat           ← simple single-turn chat (existing)
  └── GET  /api/v1/legal/stream?q=<query>   ← SSE legal agent stream

agent-orchestrator (NestJS, internal)
  └── Supervisor -> Researcher -> Drafter loop
```

---

## 2. Legal Agent SSE Endpoint

### Endpoint
```
GET /api/v1/legal/stream?q=<url-encoded-query>
```

### Headers required
```
Authorization: Bearer <jwt>
Accept: text/event-stream
```

### Response
- Content-Type: `text/event-stream`
- Each event: `data: <JSON>\n\n`
- Response header `X-Thread-Id: thread_<uuid>` (for future cancellation)

### Lifecycle

```
Client opens GET /api/v1/legal/stream?q=...
            │
            ▼
[agent_status] supervisor start   ← "Analyzing: <query>"
[agent_status] supervisor done    ← "Intent: statute_lookup"
            │
            ▼
[agent_status] researcher start   ← "Searching laws, cases, and patents..."
[tool_execution] search_laws running
[vfs_update]  facts.txt updated   ← SourcesPanel refreshes here
[tool_execution] search_laws success
[agent_status] researcher done    ← "Wrote facts.txt"
            │
            ▼
[agent_status] drafter start      ← "Drafting formal legal response..."
[vfs_update]  draft.txt updated   ← DraftPanel refreshes here
[agent_status] drafter done
[content_chunk] ...               ← DraftPanel typewriter output
[content_chunk] ...
[content_chunk] ...
[done]                            ← close EventSource / abort fetch
```

---

## 3. SSE Event Payload Spec

All events have the shape `{ "type": string, "data": object }`.
Switch on `type` to route each event to the correct UI component.

### A. `agent_status`
Drives the left ChatPanel step tracker and the overall `agentStatus` state.

```typescript
type AgentStatusEvent = {
  type: "agent_status";
  data: {
    agent: "supervisor" | "researcher" | "drafter" | "error" | "system";
    status: "start" | "done" | "error";
    message: string;   // human-readable description
    ts: number;        // Unix ms timestamp
  };
};
```

| `agent` | `status` | UI action |
|---|---|---|
| `supervisor` | `start` | Show step 1 as active (spinner) |
| `supervisor` | `done` | Mark step 1 complete |
| `researcher` | `start` | Show step 2 as active |
| `researcher` | `done` | Mark step 2 complete, SourcesPanel ready |
| `drafter` | `start` | Show step 3 as active |
| `drafter` | `done` | Mark step 3 complete |
| `error` | `error` | Show error banner with `message` |

---

### B. `tool_execution`
Shows individual tool calls in the collapsible ToolTracker component.

```typescript
type ToolExecutionEvent = {
  type: "tool_execution";
  data: {
    tool_name: "search_laws" | "search_cases" | "search_patents" | "write_file" | "read_file" | "ls" | "write_todos";
    status: "running" | "success" | "error";
    query?: string;      // the search query passed to the tool
    latency_ms?: number; // set on success/error
    ts: number;
  };
};
```

Example sequence:
```json
{ "type": "tool_execution", "data": { "tool_name": "search_laws", "status": "running", "query": "违约金上限", "ts": 1711189200000 } }
{ "type": "tool_execution", "data": { "tool_name": "search_laws", "status": "success", "latency_ms": 340, "ts": 1711189200340 } }
```

---

### C. `vfs_update`
Fires whenever an agent writes a file to the Virtual Filesystem.
Use this to refresh panel contents in real-time **without polling**.

```typescript
type VfsUpdateEvent = {
  type: "vfs_update";
  data: {
    path: "facts.txt" | "draft.txt" | "todos.txt";
    content: string;   // full current file content
    ts: number;
  };
};
```

| `path` | UI target |
|---|---|
| `facts.txt` | SourcesPanel - render as structured law/case citations |
| `draft.txt` | DraftPanel - render as formatted legal text |
| `todos.txt` | Optional: task progress indicator |

---

### D. `content_chunk`
80-character chunks of the final draft text for typewriter effect.
Chunks arrive in order. Append each to build the full draft string.

```typescript
type ContentChunkEvent = {
  type: "content_chunk";
  data: {
    text: string;  // partial text chunk (~80 chars)
    ts: number;
  };
};
```

---

### E. `done`
Signals the stream is complete. Close the connection immediately.

```typescript
type DoneEvent = {
  type: "done";
  data: { ts: number };
};
```

---

## 4. Frontend Hook: `useAgentStream`

Location: `frontend/web/src/hooks/useAgentStream.ts`

### API

```typescript
const { state, run, abort } = useAgentStream();
```

### `state` shape

```typescript
type AgentStreamState = {
  agentStatus: "idle" | "supervisor" | "researcher" | "drafter" | "done" | "error";
  statusEvents: AgentStatusEvent[];     // full history of agent_status events
  toolEvents: ToolEvent[];              // full history of tool_execution events
  vfsFiles: Record<string, string>;     // { "facts.txt": "...", "draft.txt": "..." }
  draftChunks: string[];                // individual content_chunk texts
  draft: string;                        // assembled full draft (join of chunks)
  isStreaming: boolean;                 // true while SSE connection is open
  error: string | null;
};
```

### `run(query: string)`
Opens the SSE stream for the given query. Automatically aborts any in-flight stream first.

```typescript
await run("买卖合同违约金有没有上限？");
```

### `abort()`
Aborts the current SSE connection immediately.

---

## 6. Error Handling

| Scenario | Event emitted | UI behavior |
|---|---|---|
| Qdrant offline / search fails | `agent_status` with `status: "error"` | Red banner: show `message` |
| LLM timeout (>180s) | `agent_status` with `status: "error"` | Same |
| User aborts | `abort()` called | `isStreaming = false`, panels keep last state |
| Auth failure (401) | HTTP 401 before stream opens | Redirect to login |
| Missing query | HTTP 400 before stream opens | Inline input field error |

---

## 7. Existing Endpoints (unchanged)

### Auth

```
POST /api/auth/register   body: { email, password }   -> { token }
POST /api/auth/login      body: { email, password }   -> { token }
GET  /api/auth/me                                     -> { id, email, role }
```

### Simple Chat (non-agent)

```
POST /api/chat
body: { model: "gemini/gemini-3.1-flash", prompt: "...", useWebSearch?: boolean }
-> { ok, text, usage, durationMs }
```

### Health

```
GET /api/health           -> { status: "ok" }
GET /api/catalog/models   -> [{ id, label, provider, ... }]
```

---

## 8. Rules

- **No regex on SSE text.** Route purely by `event.type`.
- **No polling.** Use `vfs_update` events to update panels.
- **One `EventSource` per session.** `useAgentStream` enforces this via `AbortController`.
- All auth tokens go in the `Authorization: Bearer <jwt>` header. Never in query params.
- The Next.js proxy at `/api/[...path]/route.ts` transparently forwards SSE streams including the `content-type: text/event-stream` header.

---

## 9. UI Component Architecture (Premium Redesign)

### App Shell (`components/screens/agent-workbench-screen.tsx`)

Top-level shell. Manages per-session conversation list, sidebar, topbar, and conditionally renders `ArtifactsPanel` when drafting begins.

```
AgentWorkbenchScreen
  ├── <aside class="sidebar">     — conversation history + user menu
  ├── <main class="main-area">
  │     ├── <div class="topbar">  — current matter title + status badge
  │     └── <div class="content-pane">
  │           ├── <ChatColumn>    — always visible
  │           └── <ArtifactsPanel> — slides in when agentStatus === "drafter" | "done"
```

**Artifacts trigger condition:**
```typescript
const hasDraft = !!state.draft || state.agentStatus === "drafter" || state.agentStatus === "done";
// hasDraft === true => ArtifactsPanel renders with CSS animation panel-slide-in
```

---

### ChatColumn (`components/agent/chat-column.tsx`)

Handles all user interaction. Consumes `useAgentStream` state to display inline thinking traces.

| Feature | Implementation |
|---|---|
| Drag & drop file upload | `onDragEnter` / `onDrop` on `.input-bar` div |
| Auto-resize textarea | `scrollHeight` recalc on every `onChange` |
| Message bubbles | `.msg-row.user` / `.msg-row.assistant` with animation |
| Inline thinking trace | `<ThinkingTrace>` collapsible — shows step tracker + tool call rows |
| Empty state | `<EmptyState>` with 4 suggestion cards |

**ThinkingTrace collapses** into a single pill showing tool count once the agent is done.

**Tool call row format** (from `tool_execution` SSE events):
```
search_laws("违约金上限")   ✓  340ms
write_file("draft.txt")     ↻  running
```

---

### ArtifactsPanel (`components/agent/artifacts-panel.tsx`)

Two-tab canvas:

| Tab | Content | Source Data |
|---|---|---|
| `Document` | Full draft with typewriter caret, copy + export buttons | `state.draft` (assembled `content_chunk` events) |
| `Sources (N)` | Citation cards auto-typed law / case / patent | `state.vfsFiles["facts.txt"]` via `vfs_update` event |

**Skeleton loading** renders while `isGenerating && !draft`.

**Export** downloads draft as `.md` via `Blob` + `URL.createObjectURL`.

---

### Login Screen (`components/screens/login-screen.tsx`)

Two-column layout: brand panel left, auth form right. Tabs between Sign in / Register. Calls:
- `POST /api/auth/login`
- `POST /api/auth/register`

Redirects to `/workbench` on success.

---

## 10. Terminology Management UI (`app/knowledge/page.tsx`)

**Layout:** Full page Knowledge Base Data Table with a left sidebar navigation. Follows the `globals.css` Glassmorphism variables for a premium, dark-mode styling.

### API Hooks:
- `GET /api/v1/terminology`: Fetches array of institution terms.
- `POST /api/v1/terminology`: Adds a single term via an inline form row.
- `POST /api/v1/terminology/import`: Uploads base64 encoded Excel via a dedicated drag-and-drop landing component.

### Component Structure:
- `KnowledgeLayout`: Outer wrapper with Sidebar (navigates between Terms, Cases, and Patents).
- `TerminologyTable`: High-end glassmorphic paginated table showing `zh`, `en`, `domain`, `source`. Row-level micro-hover effects.
- `TerminologyUploader`: Modal or Header Drag-Drop area, intelligently parses `.xlsx` to base64, tracking progress to the backend.

---

## 11. Dual-Pane Document Editor (`app/workbench/[caseId]/editor/page.tsx`)

**Layout:** Immersive ~50:50 split Full-screen Editor mode. The primary system top navigation and sidebar are hidden to maximize document view canvas.

### Data Structure (Draft Tracking)
- `OriginalPane` (Left): Renders source document segment by segment (Read-only).
- `TranslationPane` (Right): Renders editable content blocks aligned vertically with the Original source.

### Premium UI Features:
1. **Synced Scrolling:** Left and right panes track scroll positions equivalently.
2. **Paragraph-Level Mapping:** Hovering over a paragraph in the original pane illuminates the corresponding translated block, and vice-versa.
3. **Terminology Glow:** Exact matches from the terminology dictionary (`GET /api/v1/terminology`) gently glow. Hovering over a term reveals its canonical translation.
4. **Header Overlay:** Minimalist glass top bar provides a "Back to Workbench" button and progress/save indicators taking up minimal vertical height.
