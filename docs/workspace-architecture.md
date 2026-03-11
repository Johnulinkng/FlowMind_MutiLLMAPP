# Workspace Architecture

## Active Layers

- `frontend/web`
  - Operator-facing Next.js app
  - Same-origin proxy routes for backend access from Vercel
- `backend/services/api-gateway`
  - Public HTTP boundary
  - Auth, session cookies, dashboards, chat dispatch, LiteLLM health checks
- `backend/services/agent-orchestrator`
  - Private workflow planning and future agent runtime logic
- `packages/contracts`
  - Shared DTOs for frontend and backend
- `gateways/litellm`
  - Model alias routing and provider-facing LiteLLM config
- `deploy`
  - Docker Compose, Kubernetes manifests, and CI/CD-aligned deployment assets

## Archived Layer

- `legacy/studio-retired`
  - Snapshot of the retired monolithic UI
  - Kept only for historical reference and one-off migration work
  - Not part of the active build, runtime, or deployment path

## Deployment Boundary

- Frontend deploys on Vercel.
- API gateway deploys as a public Node service.
- Agent orchestrator deploys as a private Node service.
- LiteLLM and MongoDB are infrastructure services behind the public frontend.
