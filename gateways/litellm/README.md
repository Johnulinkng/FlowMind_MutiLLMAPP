# LiteLLM Location

The original LiteLLM layer is still here:

- `gateways/litellm/flowmind_proxy.yaml`: provider routing and model alias mapping
- `gateways/litellm/.env`: provider API keys for the LiteLLM process

What changed is the application boundary:

- The legacy `apps/studio` server used to talk to LiteLLM directly.
- The new `backend/services/api-gateway` now owns that responsibility.
- The frontend no longer knows the LiteLLM URL or keys.

In the new architecture:

1. `frontend/web` sends requests to the Next.js proxy route.
2. The proxy forwards them to `backend/services/api-gateway`.
3. The API gateway calls LiteLLM using `LITELLM_PROXY_BASE_URL` and `LITELLM_MASTER_KEY`.
4. LiteLLM uses `gateways/litellm/flowmind_proxy.yaml` to route model aliases to upstream providers.

The same LiteLLM config is mounted by:

- `deploy/docker-compose.yml` for local full-stack runs
- `deploy/k8s/litellm.yaml` for Kubernetes deployments
