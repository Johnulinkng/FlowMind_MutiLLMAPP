# Kubernetes Base Manifests

These manifests target the backend plane:

- `mongodb.yaml`
- `litellm.yaml`
- `agent-orchestrator.yaml`
- `api-gateway.yaml`
- `ingress.example.yaml`

The active frontend is intended to stay on Vercel, so it is not included in the default Kubernetes set.
