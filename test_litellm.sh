#!/bin/bash
cat > /tmp/test_payload.json << 'JSONEOF'
{"model":"legal-intent","messages":[{"role":"user","content":"hello"}],"max_tokens":30}
JSONEOF

echo "=== Testing LiteLLM legal-intent (Claude Sonnet 4.6) ==="
curl -s -X POST http://localhost:4000/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-hanskey" \
  -d @/tmp/test_payload.json | python3 -m json.tool 2>/dev/null || echo "RAW:" && cat /tmp/test_payload.json
