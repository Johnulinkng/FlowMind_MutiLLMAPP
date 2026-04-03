#!/bin/bash
# Test LiteLLM proxy endpoints
BASE="http://127.0.0.1:4000"
KEY="sk-hanskey"

echo "=== Test gemini/gemini-3.1-flash ==="
curl -s -X POST "$BASE/v1/chat/completions" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemini/gemini-3.1-flash","messages":[{"role":"user","content":"Say hello in one word"}],"max_tokens":20}' \
  2>&1 | head -c 400
echo ""

echo "=== Test embedding dim ==="
RESULT=$(curl -s -X POST "$BASE/v1/embeddings" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"dashscope/text-embedding-v3","input":["test"]}')
echo "$RESULT" | python3 -c "import sys,json; r=json.load(sys.stdin); print('dim:', len(r['data'][0]['embedding']))" 2>&1
