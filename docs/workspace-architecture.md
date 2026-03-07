# Workspace Architecture

## Layers

- `apps/studio`: the only deployable app in this repository. It owns UI, auth, analytics aggregation, and gateway dispatch.
- `gateways/litellm`: provider-facing config for the local LiteLLM proxy. This keeps upstream model routing out of app code.
- `scripts`: workspace-level automation such as bootstrap, start/stop, MongoDB wiring, and data migration.
- `runtime`: local-only artifacts such as logs, pid files, and optional snapshots. Nothing here is part of the deployed app.

## Why This Split

- App code and infrastructure glue no longer live in the same folder.
- Vercel can target `apps/studio` directly without knowing about local runtime or Python tooling.
- Local stack automation still lives at the repo root because it orchestrates multiple layers.
- Adding a second app later does not require reshaping the existing Studio code again.

## Deployment Boundary

- Deploy `apps/studio` to Vercel.
- Run LiteLLM separately wherever you host your gateway.
- Keep MongoDB, session secrets, and gateway base URL in the Studio environment, not in workspace-level files.
