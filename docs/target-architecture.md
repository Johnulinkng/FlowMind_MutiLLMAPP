# Target Architecture

## Active Structure

- `frontend/web`
  - Next.js App Router UI
  - BFF-style server rendering against the API gateway
  - Design system, workspace shell, and operator console views
- `backend/services/api-gateway`
  - Public HTTP API
  - Service aggregation
  - LiteLLM health proxying
  - Agent orchestration facade
- `backend/services/agent-orchestrator`
  - Internal workflow planning service
  - Future home for agent state machines, tools, and task decomposition
- `packages/contracts`
  - Shared DTOs and domain contracts

## Migration Strategy

1. Keep `legacy/studio-retired` only as a historical snapshot.
2. Move all product work into `frontend/web` and `backend/services/*`.
3. Keep auth, chat dispatch, analytics, and LiteLLM access inside dedicated backend modules.
4. Do not add new features to the archived legacy app.

## Deployment Standard

- Frontend should remain stateless and only call the API gateway.
- API gateway owns internet-facing auth, rate limiting, and request composition.
- Agent microservices stay private and communicate over internal transport.
- LiteLLM and database credentials never flow into the browser bundle.
