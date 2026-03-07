# FlowMind Multi-LLM Workspace

This repository is organized as a small workspace instead of a flat app directory.

## Layout

- `apps/studio/`: the user-facing console, auth flow, Mongo-backed admin dashboard, and Vercel entrypoint
- `gateways/litellm/`: LiteLLM proxy config and local gateway `.env`
- `scripts/`: local start/stop scripts plus MongoDB setup and data migration helpers
- `runtime/`: local logs, pid files, and optional local data snapshots
- `docs/`: notes and local reference material

See `docs/workspace-architecture.md` for the responsibilities of each layer.

## Environment

App settings live in `apps/studio/.env`.

Required values:
- `MONGODB_URI`
- `MONGODB_DB_NAME`
- `SESSION_SECRET`
- `LITELLM_PROXY_BASE_URL`
- `LITELLM_MASTER_KEY`

Optional values:
- `FLOWMIND_ALLOW_REGISTRATION`
- `FLOWMIND_BOOTSTRAP_ADMIN_EMAIL`
- `FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD`
- `FLOWMIND_BOOTSTRAP_ADMIN_PHONE`
- `FLOWMIND_BOOTSTRAP_ADMIN_NAME`
- `FLOWMIND_APP_TITLE`
- `PORT`

Gateway provider keys live in `gateways/litellm/.env`.

## Local Run

Bootstrap the workspace:

```powershell
npm run bootstrap
```

Start only the Studio app:

```bash
npm start
```

Start the full local stack:

```powershell
npm run start:stack
```

Stop the full local stack:

```powershell
npm run stop:stack
```

## MongoDB

Write a MongoDB URI into the app env file and configure the local MongoDB MCP server:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\set-mongodb.ps1 -MongoUri "mongodb+srv://..."
```

Migrate a local storage snapshot into MongoDB:

```bash
npm run migrate:mongo -- --uri "mongodb+srv://..."
```

## Deployment

The Studio app is the deployable unit. On Vercel:
- set the project root directory to `apps/studio`
- keep `apps/studio/vercel.json` as the active config
- provide a public `LITELLM_PROXY_BASE_URL`

The deployed app still needs a public LiteLLM gateway. `LITELLM_PROXY_BASE_URL` cannot point at `http://127.0.0.1:4000` in a real Vercel deployment.
