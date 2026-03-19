# FlowMind Legal Project Architecture Guide

## 1. Purpose

This document is the single architecture guide for the active FlowMind legal product.

It defines:

- the target system shape
- the directory rules
- the service boundaries
- the API design direction
- the model and agent orchestration strategy
- the RAG and legal knowledge design
- the implementation roadmap
- the change discipline for future work

This guide is written against the current repository, not a theoretical greenfield system.

## 2. Non-Negotiable Rules

All future work must follow these rules:

- Write all code, comments, prompts, file content, and documentation in English.
- Keep implementations modular.
- Keep code DRY.
- Keep the architecture microservice-oriented.
- Apply the minimum necessary change.
- Do not introduce unrelated modifications.
- Do not add mock data.
- Do not add new fallback business logic. Fail fast with explicit errors instead.
- Do not hardcode provider names or provider-specific model names in frontend or agent logic.
- Do not use regex or rigid rule chains as the primary intent router for legal workflows.
- Put orchestration, tool choice, and routing before the final user-facing answer.
- Implement one small feature end-to-end, verify it, then integrate it into the larger flow.

## 3. Product Goal

FlowMind is not a generic chat app.

The target product is a legal AI workbench that helps users:

- intake legal questions and case facts
- retrieve laws, cases, patents, and evidence
- build structured legal research workspaces
- generate first drafts of legal output
- review citations, structure, and risk points
- keep auditability across prompts, retrieval, reasoning, and output artifacts

The system must support Chinese legal use cases while keeping the model layer configurable behind a gateway.

## 4. Target Runtime Shape

The runtime must stay layered:

1. Browser
2. `frontend/web`
3. Next.js same-origin proxy
4. `backend/services/api-gateway`
5. `backend/services/agent-orchestrator`
6. `gateways/litellm`
7. provider models, legal small models, RAG services, MongoDB, vector database

The core rule is simple:

- the browser only knows the frontend
- the frontend only knows the API gateway
- the API gateway is the only public backend contract
- the agent orchestrator is private
- LiteLLM is infrastructure, not a public app layer

## 5. Current Repository Lanes

The current repository already has the correct top-level lanes. Keep using them.

```text
FlowMind_MutiLLMAPP/
  backend/
    services/
      api-gateway/
      agent-orchestrator/
  frontend/
    web/
  gateways/
    litellm/
  packages/
    contracts/
  deploy/
  scripts/
  runtime/
```

Current lane meaning:

- `frontend/web`
  - all user-facing pages
  - workbench, admin, auth, legal workspace UI
  - same-origin proxy routes only
- `backend/services/api-gateway`
  - auth, sessions, API contracts, persistence, workspaces, dashboard, job status
  - legal product entrypoint
- `backend/services/agent-orchestrator`
  - DeepAgent-style planning
  - legal task orchestration
  - tool usage
  - sub-agent coordination
- `gateways/litellm`
  - public model ID to real provider mapping
  - upstream credentials
  - request routing and retries
- `packages/contracts`
  - shared DTOs and domain contracts
- `scripts`
  - start, stop, restart, logs, smoke, bootstrap
- `runtime`
  - local runtime data only

## 6. Folder Creation Rules

Do not create new folders by default.

Create inside an existing lane first.

Use this decision rule:

- If the change is only a new domain inside an existing service, add a new module inside that service.
- If the change needs a different scaling profile, a different runtime dependency, a private deployment boundary, or a separate data lifecycle, create a new service folder.
- If the change is shared by multiple services, create or extend a package under `packages/`.
- Do not create top-level experimental folders.
- Do not create catch-all folders like `misc`, `utils2`, `temp`, or `new`.

### 6.1 When not to create a new service

Do not create a new backend service for:

- one new API endpoint
- one new agent prompt
- one new page
- one new retrieval tool
- one small database collection

These should stay inside current services.

### 6.2 When to create a new service

Create a new backend service only when one of these becomes true:

- it needs its own deployment schedule
- it depends on a different infrastructure stack
- it must stay on a private network boundary
- it has long-running asynchronous workloads
- it needs separate scaling from `api-gateway`

## 7. Recommended Future Directory Shape

Do not create all of these folders immediately.

This is the target shape to grow toward as the legal product expands:

```text
FlowMind_MutiLLMAPP/
  backend/
    services/
      api-gateway/
        src/
          modules/
            auth/
            catalog/
            health/
            chat/
            dashboard/
            legal-workspaces/
            legal-cases/
            legal-documents/
            legal-research/
            legal-artifacts/
            legal-jobs/
      agent-orchestrator/
        src/
          legal/
            planning/
            tools/
            workflows/
            prompts/
            evaluators/
      knowledge-ingestion/          # create later only if needed
      knowledge-retrieval/          # create later only if needed
  frontend/
    web/
      src/
        app/
        components/
        features/
          legal-workspace/
          legal-research/
          legal-drafting/
          admin-ops/
  gateways/
    litellm/
      flowmind_proxy.yaml
  packages/
    contracts/
    domain-legal/                  # create later
    prompts/                       # create later
    evals/                         # create later
```

## 8. Service Responsibilities

### 8.1 Frontend Web

`frontend/web` is responsible for:

- login and user session screens
- legal workspace pages
- research result viewers
- draft review UI
- admin and operations UI
- same-origin API proxy only

`frontend/web` must never own:

- provider keys
- LiteLLM base URLs
- provider-specific model IDs
- legal workflow business logic
- citation verification logic

### 8.2 API Gateway

`backend/services/api-gateway` is the public backend boundary.

It owns:

- auth and sessions
- user and admin APIs
- case and workspace lifecycle APIs
- chat and legal task dispatch
- persistence orchestration
- usage logs and audit logs
- legal artifact metadata
- health and job status aggregation
- public model catalog

It must not own:

- full prompt planning logic
- retrieval strategy logic
- DeepAgent task decomposition
- provider-specific routing internals

### 8.3 Agent Orchestrator

`backend/services/agent-orchestrator` is the private intelligence layer.

It owns:

- task planning
- LLM-driven intent routing
- DeepAgent workflow execution
- tool calls
- research task breakdown
- drafting task breakdown
- evidence extraction
- citation verification orchestration

It must not be called directly by the browser.

### 8.4 LiteLLM Gateway

`gateways/litellm` owns:

- stable public model IDs to real provider mappings
- provider credentials
- request mode selection
- retries and provider routing
- provider abstraction

The business rule is:

- public model IDs are business roles
- provider models are infrastructure details

For this legal project, the public model catalog should evolve from vendor-style IDs to role-style IDs.

Bad:

- `openai-studio`
- `gemini-vision`
- `deepseek-chat`

Good:

- `legal-supervisor`
- `legal-research`
- `legal-drafting`
- `legal-review`
- `legal-vision`
- `legal-embedding`

The public ID lives in `model-catalog.ts`.
The real provider mapping lives in `flowmind_proxy.yaml`.

## 9. Model Architecture

The legal product should use role-based model orchestration.

### 9.1 Model roles

- `legal-supervisor`
  - strongest reasoning model
  - used for planning, decomposition, and high-level synthesis
- `legal-research`
  - fast model with search or tool support
  - used for retrieval-guided reasoning
- `legal-drafting`
  - legal fine-tuned model
  - used for structured legal drafting and style alignment
- `legal-review`
  - accuracy-focused review model
  - used for consistency and citation checking
- `legal-vision`
  - multimodal model for images, scans, screenshots, or evidence attachments
- `legal-embedding`
  - embedding model for laws, cases, and patent documents

### 9.2 Source of truth

- public model ID and capabilities:
  - `backend/services/api-gateway/src/modules/catalog/model-catalog.ts`
- real upstream routing:
  - `gateways/litellm/flowmind_proxy.yaml`

### 9.3 Coordination rule

- frontend requests a public model ID only
- agent workflows refer to public model roles only
- provider and deployment details stay in LiteLLM
- if a model changes capability, update both routing and capability flags together

## 10. Agent Orchestration Strategy

The legal product must use LLM-led orchestration, not hardcoded rule trees.

### 10.1 Core pattern

Use a supervisor pattern with sub-agents:

- Supervisor agent
  - receives the user task
  - builds the plan
  - decides which sub-agent to invoke
- Research sub-agent
  - runs retrieval across laws, cases, patents, and evidence
- Drafting sub-agent
  - writes legal output from verified research context
- Review sub-agent
  - checks legal structure, citations, missing support, and formatting

### 10.2 Tool exposure rule

Each sub-agent should get only the tools it needs.

Examples:

- Research sub-agent gets retrieval tools, not final export tools.
- Drafting sub-agent gets artifact read tools, not raw ingestion tools.
- Review sub-agent gets citation check and structure check tools, not ingestion tools.

### 10.3 No rigid intent regex

Do not build the legal workflow around regex intent matching.

Allowed:

- LLM classification
- plan generation
- tool selection policies
- explicit workflow state machines after planning

Not allowed:

- giant `if else` trees based on user sentence keywords
- regex-based direct answer routing for legal business flows

## 11. Knowledge and RAG Architecture

The legal system should separate knowledge domains clearly.

### 11.1 Required collections

Use separate collections or indexes for:

- laws
- cases
- patents
- uploaded evidence
- workspace notes

Recommended vector collections:

- `laws_collection`
- `cases_collection`
- `patents_collection`
- `evidence_collection`

### 11.2 Required metadata

Every retrieved legal chunk should carry metadata:

- source type
- source ID
- title
- jurisdiction
- effective date
- expiry or repeal date if applicable
- article or section number
- citation text
- document version
- ingestion timestamp

### 11.3 Temporal legal retrieval

Legal retrieval must be time-aware.

Do not retrieve laws as plain timeless text.

For statutes and regulations, keep:

- effective date
- invalid date
- revision version

This is required for legal correctness.

### 11.4 RAGFlow and external frameworks

RAGFlow or similar open-source tooling may be used for:

- ingestion
- chunking
- indexing
- retrieval services

Do not use an external RAG product frontend as the product UI.

The FlowMind frontend remains `frontend/web`.

## 12. Data Architecture

MongoDB remains the operational store.

### 12.1 Current collections

Already present or implied:

- `users`
- `usage_logs`

### 12.2 Required legal-domain collections

Add these next inside the gateway service:

- `workspaces`
- `legal_cases`
- `documents`
- `document_versions`
- `research_runs`
- `retrieval_hits`
- `draft_artifacts`
- `review_artifacts`
- `job_runs`
- `audit_logs`

### 12.3 Persistence rule

Store:

- user identity and role
- case metadata
- workspace state
- research result references
- draft artifact versions
- audit trail

Do not store:

- unbounded raw prompt logs by default
- duplicated provider payloads everywhere
- the same citation blob in multiple collections

## 13. Public API Design

All browser traffic must terminate at the API gateway.

### 13.1 Core public endpoints

Keep these lanes:

- auth and session
- metadata and models
- workspace management
- research execution
- drafting execution
- review execution
- artifact access
- admin and job monitoring

### 13.2 Recommended endpoint shape

```text
GET    /api/meta
GET    /api/models
GET    /api/session
POST   /api/auth/register
POST   /api/auth/login
POST   /api/auth/logout

POST   /api/workspaces
GET    /api/workspaces/:workspaceId
PATCH  /api/workspaces/:workspaceId

POST   /api/workspaces/:workspaceId/intake
POST   /api/workspaces/:workspaceId/research
POST   /api/workspaces/:workspaceId/drafts
POST   /api/workspaces/:workspaceId/review
GET    /api/workspaces/:workspaceId/timeline
GET    /api/workspaces/:workspaceId/artifacts

POST   /api/documents
GET    /api/documents/:documentId
POST   /api/documents/:documentId/versions

POST   /api/retrieval/search
POST   /api/chat

GET    /api/admin/dashboard
GET    /api/admin/jobs
GET    /api/admin/workspaces/:workspaceId
```

### 13.3 Gateway behavior rule

The gateway should:

- validate auth
- validate workspace ownership
- validate input schema
- create persistent job records
- delegate orchestration to `agent-orchestrator`
- persist final outputs and status
- return explicit status objects

## 14. Private Agent Interface Design

The private orchestrator should expose business task methods, not provider-specific methods.

Good private operations:

- `planLegalTask`
- `runLegalResearch`
- `generateLegalDraft`
- `reviewLegalDraft`
- `extractEvidenceFacts`
- `verifyCitations`
- `summarizeCaseTimeline`

Bad private operations:

- `callOpenAiForResearch`
- `callGeminiDraft`
- `fallbackToDeepSeek`

## 15. Frontend Feature Structure

Inside `frontend/web`, build by feature.

Recommended shape:

```text
frontend/web/src/
  app/
    login/
    workbench/
    admin/
    workspace/
  components/
  features/
    legal-workspace/
    legal-research/
    legal-drafting/
    legal-review/
    admin-ops/
  lib/
```

Rules:

- shared presentational components go in `components/`
- domain UI state and feature flows go in `features/`
- HTTP and browser API helpers go in `lib/`
- do not place business logic inside page files

## 16. Implementation Roadmap

Build in this order.

### Phase 0: Keep the current base stable

- keep auth, health, model catalog, dashboard, and stack scripts working
- keep frontend proxy and gateway boundary stable

### Phase 1: Legal workspace domain

Add inside `api-gateway`:

- `legal-workspaces`
- `legal-cases`
- `legal-documents`
- `legal-artifacts`

Add inside frontend:

- workspace list
- workspace detail
- case intake form
- artifact viewer

### Phase 2: Agent workflow domain

Add inside `agent-orchestrator`:

- planning
- tool registry
- legal workflow runner
- retrieval tool wrappers
- drafting prompts

### Phase 3: Knowledge retrieval domain

Integrate:

- vector store
- laws ingestion
- cases ingestion
- patents ingestion
- evidence ingestion

Only create a separate `knowledge-ingestion` service if ingestion becomes operationally heavy.

### Phase 4: Review and audit domain

Add:

- citation validation
- artifact versioning
- review output comparison
- audit logs
- evaluation runs

### Phase 5: Regional and compliance architecture

If the product later needs separate deployment for different regions:

- keep offshore model gateway and database together
- do not make a mainland database the primary database for an offshore legal gateway
- split region stacks cleanly instead of building one mixed cross-border transactional path

## 17. Deployment Direction

Current deployment shape:

- `frontend/web` can stay stateless
- `api-gateway` is the public backend entrypoint
- `agent-orchestrator` stays private
- LiteLLM and MongoDB stay behind the gateway

Architectural deployment rule:

- keep `api-gateway` and LiteLLM close to each other
- keep the operational database close to the gateway
- avoid cross-border transactional database calls as the primary runtime path
- keep provider keys and model routing outside frontend deployments

## 18. Testing and Delivery Rules

Every meaningful feature should ship with:

- one API smoke path
- one database persistence check
- one frontend path check
- one agent orchestration check if the feature touches orchestration

Required checks after model changes:

- `/api/health`
- `/api/models`
- plain text chat
- search-enabled chat
- image-enabled input if supported

Use the existing commands:

```bash
npm run build
npm run stack:up
npm run stack:restart
npm run stack:status
npm run stack:logs
npm run smoke:stack
npm run smoke:api
```

Judge behavior by the original returned JSON, not by assumptions.

## 19. Do and Do Not

Do:

- keep business roles stable
- keep provider mapping configurable
- keep service boundaries clean
- keep legal workflows auditable
- keep retrieval domain-specific
- keep new changes minimal and architecture-consistent

Do not:

- hardcode provider logic in frontend
- hardcode provider logic in agent prompts
- mix planning, retrieval, drafting, and review into one giant prompt
- create random folders without a boundary reason
- expose private services directly to the browser
- rely on regex intent routing for legal product behavior
- build the final answer path around fallback branches

## 20. Immediate Next Implementation Targets

The next implementation work should happen in this order:

1. Convert the public model catalog from vendor-centric IDs to role-centric legal IDs.
2. Add legal workspace modules in `api-gateway`.
3. Add legal workflow planning modules in `agent-orchestrator`.
4. Add legal workspace UI in `frontend/web`.
5. Add retrieval-backed legal research APIs.
6. Add drafting and review artifact pipelines.

This order keeps the current stack stable while moving the repo toward the correct legal product architecture.
