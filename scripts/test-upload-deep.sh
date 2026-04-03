#!/bin/bash
# Deep upload test: verify file write, parseStatus progression, and document text retrieval
set -uo pipefail
BASE="http://127.0.0.1:4300"
SESSION_COOKIE=""

req() {
  local method=$1 path=$2 body=${3:-}
  local args=(-s -X "$method" --max-time 30)
  [[ -n "$SESSION_COOKIE" ]] && args+=(-H "Cookie: flowmind_session=$SESSION_COOKIE")
  [[ -n "$body" ]] && args+=(-H "Content-Type: application/json" -d "$body")
  curl "${args[@]}" "$BASE$path"
}

echo "=== FlowMind Upload Deep Test ==="

# Login
TS=$(date +%s)
EMAIL="upload-test-${TS}@test.com"
PW="TestPass1234"
req POST /api/auth/register "{\"displayName\":\"UploadTest\",\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}" > /dev/null

LOGIN_RESP=$(curl -si -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}" --max-time 10)
SESSION_COOKIE=$(echo "$LOGIN_RESP" | grep -i 'set-cookie: flowmind_session=' | sed 's/.*flowmind_session=\([^;]*\).*/\1/' | tr -d '\r')
echo "Logged in: ${SESSION_COOKIE:0:20}..."

# Create case
CASE_R=$(req POST /api/v1/cases '{"title":"Upload Deep Test"}')
CASE_ID=$(echo "$CASE_R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)
echo "Case: $CASE_ID"

# --- Test 1: TXT file ---
echo ""
echo "--- Test 1: TXT upload ---"
TXT_CONTENT="This is a real patent document test. The invention relates to a method for processing legal documents using artificial intelligence. The system comprises multiple components including a document parser, an embedding engine, and a retrieval module."
B64=$(echo -n "$TXT_CONTENT" | base64 -w0)
R=$(req POST "/api/v1/cases/$CASE_ID/documents" "{\"filename\":\"test_patent.txt\",\"base64Content\":\"$B64\"}")
echo "Upload response: $R"
DOC_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)
echo "Doc ID: $DOC_ID"

# Check file on disk
UPLOAD_DIR="/app/FlowMind_Live/deploy/uploads"
echo "Files in upload dir matching $DOC_ID:"
ls -la "$UPLOAD_DIR" 2>/dev/null | grep "$DOC_ID" || echo "  (not found in $UPLOAD_DIR)"
# Try alternate paths
find /app -name "${DOC_ID}*" 2>/dev/null | head -5 || echo "  (not found anywhere under /app)"

# Poll parseStatus for up to 30s
echo "Polling parseStatus..."
for i in $(seq 1 10); do
  sleep 3
  DOCS=$(req GET "/api/v1/cases/$CASE_ID/documents")
  STATUS=$(echo "$DOCS" | grep -o '"parseStatus":"[^"]*"' | head -1 | cut -d'"' -f4)
  echo "  [$i] parseStatus: $STATUS"
  if [[ "$STATUS" == "completed" || "$STATUS" == "failed" ]]; then
    break
  fi
done

# Check document text endpoint
echo "Document text:"
TEXT_R=$(curl -s --max-time 10 "$BASE/api/v1/internal/documents/$DOC_ID/text")
echo "$TEXT_R" | head -c 300
echo ""

# Check full document record
echo "Full document record:"
req GET "/api/v1/cases/$CASE_ID/documents" | python3 -c "
import sys, json
docs = json.load(sys.stdin)
for d in docs:
    print(f'  id: {d.get(\"id\")}')
    print(f'  filename: {d.get(\"filename\")}')
    print(f'  parseStatus: {d.get(\"parseStatus\")}')
    print(f'  sizeBytes: {d.get(\"sizeBytes\")}')
    print(f'  geminiFileUri: {d.get(\"geminiFileUri\", \"(none)\")}')
    print(f'  type: {d.get(\"type\")}')
" 2>/dev/null || echo "(python3 parse failed, raw:)" && req GET "/api/v1/cases/$CASE_ID/documents"

# Check api-gateway logs for this doc
echo ""
echo "--- Gateway logs for $DOC_ID ---"
docker logs flowmind-api-gateway --tail=50 2>&1 | grep -i "$DOC_ID\|DocumentService\|processDocument\|Gemini\|embed\|chunk" | head -30 || echo "(no matching logs)"

echo ""
echo "=== Upload Deep Test Complete ==="
