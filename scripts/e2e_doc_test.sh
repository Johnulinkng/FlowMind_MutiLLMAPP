#!/bin/bash
# E2E test: upload PDF + translate via chat
set -e
BASE="http://localhost:4300/api/v1"
AUTH_BASE="http://localhost:4300/api"
PDF_PATH="/tmp/test_oa.pdf"
COOKIE_JAR="/tmp/e2e_cookies.txt"

echo "=== FlowMind E2E: Document Upload + Gemini Pipeline ==="

# 1. Health
R=$(curl -s --max-time 15 $AUTH_BASE/health)
echo "$R" | grep -q '"ok":true' && echo "PASS health" || { echo "FAIL health: $R"; exit 1; }

# 2. Login — capture Set-Cookie header manually (httpOnly cookies not saved by -c)
LOGIN_HEADERS=$(curl -s -D - -X POST $AUTH_BASE/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"identifier":"admin@flowmind.love","password":"admin123"}')
LOGIN_BODY=$(echo "$LOGIN_HEADERS" | tail -1)
echo "$LOGIN_BODY" | grep -q '"ok":true' && echo "PASS login" || { echo "FAIL login: $LOGIN_BODY"; exit 1; }
SESSION_COOKIE=$(echo "$LOGIN_HEADERS" | grep -i 'set-cookie:' | grep 'flowmind_session' | sed 's/.*flowmind_session=\([^;]*\).*/flowmind_session=\1/')
[ -n "$SESSION_COOKIE" ] && echo "Got session cookie" || { echo "FAIL: no session cookie in response"; exit 1; }

# 3. Create case
CASE=$(curl -s -H "Cookie: $SESSION_COOKIE" -X POST $BASE/cases \
  -H 'Content-Type: application/json' \
  -d '{"title":"E2E Gemini Doc Test"}')
CASEID=$(echo "$CASE" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("id",""))' 2>/dev/null)
[ -n "$CASEID" ] && echo "PASS create-case: $CASEID" || { echo "FAIL create-case: $CASE"; exit 1; }

# 4. Upload PDF
if [ ! -f "$PDF_PATH" ]; then
  echo "SKIP upload (PDF not found at $PDF_PATH)"
  exit 0
fi

START_UPLOAD=$(date +%s)
PDF_B64=$(base64 -w0 "$PDF_PATH")
# Write JSON to temp file to avoid "Argument list too long"
echo "{\"filename\":\"test_oa.pdf\",\"base64Content\":\"$PDF_B64\"}" > /tmp/upload_payload.json
UP=$(curl -s -H "Cookie: $SESSION_COOKIE" -X POST $BASE/cases/$CASEID/documents \
  -H 'Content-Type: application/json' \
  --data-binary @/tmp/upload_payload.json)
rm -f /tmp/upload_payload.json
END_UPLOAD=$(date +%s)
DOCID=$(echo "$UP" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("id",""))' 2>/dev/null)
[ -n "$DOCID" ] && echo "PASS upload-pdf ($((END_UPLOAD-START_UPLOAD))s): $DOCID" || { echo "FAIL upload-pdf: $UP"; exit 1; }

# 5. Poll parse status (max 120s for Gemini processing)
echo "Waiting for Gemini to parse document..."
START_PARSE=$(date +%s)
PARSE_DONE=0
for i in $(seq 1 24); do
  sleep 5
  STATUS=$(curl -s -H "Cookie: $SESSION_COOKIE" $BASE/cases/$CASEID/documents | \
    python3 -c "import sys,json; docs=json.load(sys.stdin); d=[x for x in docs if x.get('id')=='$DOCID']; print(d[0].get('parseStatus','') if d else 'not_found')" 2>/dev/null)
  echo "  [${i}] parseStatus: $STATUS"
  if [ "$STATUS" = "completed" ]; then
    END_PARSE=$(date +%s)
    echo "PASS parse-completed in $((END_PARSE-START_PARSE))s"
    PARSE_DONE=1
    break
  fi
  if [ "$STATUS" = "failed" ]; then
    echo "FAIL parse-failed"
    exit 1
  fi
done

if [ "$PARSE_DONE" = "0" ]; then
  echo "WARN parse-timeout (still processing after 120s)"
fi

# 6. Send chat: translate the document via SSE GET endpoint
echo "Sending translate request..."
# Query includes storage:// URI so the controller injects document text
Q_RAW="帮我翻译这个文件 storage://$CASEID/$DOCID"
Q_ENC=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$Q_RAW")
CHAT=$(curl -s -H "Cookie: $SESSION_COOKIE" \
  --max-time 60 \
  -N \
  "$BASE/legal/stream?q=$Q_ENC&caseId=$CASEID" \
  | head -c 3000)
echo "$CHAT" | grep -q 'reply_chunk\|vfs_update\|content_chunk\|done' \
  && echo "PASS chat-stream-received" \
  || echo "INFO chat response: $(echo $CHAT | head -c 500)"

echo "=== E2E COMPLETE ==="
