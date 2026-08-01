#!/usr/bin/env bash
set -euo pipefail

: "${FLOWMIND_DEPLOY_SHA:?FLOWMIND_DEPLOY_SHA is required}"
: "${FLOWMIND_GHCR_USER:?FLOWMIND_GHCR_USER is required}"
: "${FLOWMIND_GHCR_TOKEN:?FLOWMIND_GHCR_TOKEN is required}"

image_prefix="${FLOWMIND_IMAGE_PREFIX:-ghcr.io/johnulinkng/flowmind}"
new_web_image="${image_prefix}-web:${FLOWMIND_DEPLOY_SHA}"
new_agent_image="${image_prefix}-agent:${FLOWMIND_DEPLOY_SHA}"
new_api_image="${image_prefix}-api:${FLOWMIND_DEPLOY_SHA}"

# Immutable SHA tags accumulate even after their containers are replaced. Reclaim
# every image and build-cache layer that is not referenced by a running container
# before git or Docker needs additional disk space. The active rollback images are
# still protected by their containers at this point.
docker image prune --all --force
docker builder prune --all --force

cd /root/FlowMind
git fetch origin dev
git pull --ff-only origin dev
cd deploy
bash ./sync-test-runtime-tuning.sh .env

previous_web_image="$(docker inspect --format '{{.Config.Image}}' flowmind-web 2>/dev/null || printf '%s' 'flowmind-web:local')"
previous_agent_image="$(docker inspect --format '{{.Config.Image}}' flowmind-agent-orchestrator 2>/dev/null || printf '%s' 'flowmind-agent:local')"
previous_api_image="$(docker inspect --format '{{.Config.Image}}' flowmind-api-gateway 2>/dev/null || printf '%s' 'flowmind-api:local')"

rollback() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "Prebuilt deploy failed; restoring previous service images."
    export FLOWMIND_WEB_IMAGE="$previous_web_image"
    export FLOWMIND_AGENT_IMAGE="$previous_agent_image"
    export FLOWMIND_API_IMAGE="$previous_api_image"
    docker compose up -d --no-build redis mongodb qdrant || true
    docker compose up -d --no-build litellm || true
    docker compose up -d --no-deps --no-build agent-orchestrator || true
    docker compose up -d --no-deps --no-build api-gateway || true
    docker compose up -d --no-deps --no-build web caddy || true
  fi
  exit "$status"
}
trap rollback EXIT

printf '%s' "$FLOWMIND_GHCR_TOKEN" | docker login ghcr.io -u "$FLOWMIND_GHCR_USER" --password-stdin >/dev/null
docker system prune -f

export FLOWMIND_WEB_IMAGE="$new_web_image"
export FLOWMIND_AGENT_IMAGE="$new_agent_image"
export FLOWMIND_API_IMAGE="$new_api_image"

# Pull one image at a time so decompression also stays within the small VPS budget.
docker compose pull web
docker compose pull agent-orchestrator
docker compose pull api-gateway

# Runtime-only rollout: no Dockerfile build is allowed on the test VPS.
docker compose up -d --no-build redis mongodb qdrant
docker compose up -d --no-build litellm

# A full disk leaves Redis in stop-writes-on-bgsave-error mode even after Docker
# has space again. Prove persistence and queue writes have recovered before the
# API and workers start accepting traffic.
docker exec flowmind-redis redis-cli BGSAVE >/dev/null 2>&1 || true
redis_writable=0
for attempt in $(seq 1 12); do
  if docker exec flowmind-redis redis-cli SET flowmind:deploy:write-check "$FLOWMIND_DEPLOY_SHA" EX 60 \
      | grep -q '^OK$'; then
    redis_writable=1
    break
  fi
  sleep 5
done
if [ "$redis_writable" -ne 1 ]; then
  echo "Redis did not recover writable persistence after disk cleanup."
  docker logs --tail 120 flowmind-redis || true
  exit 1
fi

docker compose up -d --no-deps --no-build web
docker compose up -d --no-deps --no-build caddy
docker compose up -d --no-deps --no-build agent-orchestrator
docker compose up -d --no-deps --no-build api-gateway

for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error --max-time 20 http://127.0.0.1:4300/api/health >/tmp/flowmind-test-health.json; then
    break
  fi
  if [ "$attempt" -eq 30 ]; then
    echo "API health did not recover after prebuilt rollout."
    docker compose ps web agent-orchestrator api-gateway caddy || true
    docker logs --tail 200 flowmind-api-gateway || true
    docker logs --tail 120 flowmind-agent-orchestrator || true
    exit 1
  fi
  sleep 5
done

for container in flowmind-web flowmind-agent-orchestrator flowmind-api-gateway; do
  revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$container")"
  if [ "$revision" != "$FLOWMIND_DEPLOY_SHA" ]; then
    echo "$container revision mismatch: expected=$FLOWMIND_DEPLOY_SHA actual=$revision"
    exit 1
  fi
done

docker compose ps web agent-orchestrator api-gateway caddy
cat /tmp/flowmind-test-health.json

# Once the new revision is healthy, its replaced predecessor is no longer needed
# for rollback and can be removed so the next immutable rollout has headroom.
docker image prune --all --force
trap - EXIT
