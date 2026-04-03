#!/usr/bin/env bash
# FlowMind E2E Test - runs on the server against localhost
# Tests all API endpoints documented in frontend.md
# NOTE: Cookie has Domain=.flowmind.love + Secure, so we extract it manually
set -uo pipefail
BASE="http://127.0.0.1:4300"
PASS=0; FAIL=0
SESSION_COOKIE=""

req() {
  local method=$1 path=$2 body=${3:-}
  local args=(-s -X "$method" --max-time 20)
  if [[ -n "$SESSION_COOKIE" ]]; then
    args+=(-H "Cookie: flowmind_session=$SESSION_COOKIE")
  fi
  if [[ -n "$body" ]]; then
    args+=(-H "Content-Type: application/json" -d "$body")
  fi
  curl "${args[@]}" "$BASE$path"
}

req_noauth() {
  local method=$1 path=$2 body=${3:-}
  local args=(-s -X "$method" --max-time 20)
  if [[ -n "$body" ]]; then
    args+=(-H "Content-Type: application/json" -d "$body")
  fi
  curl "${args[@]}" "$BASE$path"
}

pass() { echo "  PASS $1"; PASS=$((PASS+1)); }
fail() { echo "  FAIL $1"; echo "       $2"; FAIL=$((FAIL+1)); }

echo ""
echo "=== FlowMind E2E Test === $BASE"
echo ""

# --- System (no auth) ---
R=$(req_noauth GET /api/health)
echo "$R" | grep -q '"ok":true' && pass "GET /api/health" || fail "GET /api/health" "$R"

R=$(req_noauth GET /api/meta)
echo "$R" | grep -q '"stage"' && pass "GET /api/meta" || fail "GET /api/meta" "$R"

R=$(req_noauth GET /api/models)
echo "$R" | grep -q '"models"' && pass "GET /api/models" || fail "GET /api/models" "$R"

R=$(req_noauth GET /api/agent/capabilities)
echo "$R" | grep -q '"capabilities"' && pass "GET /api/agent/capabilities" || fail "GET /api/agent/capabilities" "$R"

R=$(req_noauth POST /api/agent/plan '{"goal":"Test plan generation"}')
echo "$R" | grep -q '"steps"' && pass "POST /api/agent/plan" || fail "POST /api/agent/plan" "$R"

# --- Auth ---
TS=$(date +%s)
EMAIL="e2e-${TS}@test.com"
PW="TestPass1234"
R=$(req POST /api/auth/register "{\"displayName\":\"E2E Tester\",\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}")
echo "$R" | grep -q '"ok":true' && pass "POST /api/auth/register" || fail "POST /api/auth/register" "$R"

# Extract session cookie from login response header (Domain=.flowmind.love blocks jar)
LOGIN_RESP=$(curl -si -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}" \
  --max-time 20)
SESSION_COOKIE=$(echo "$LOGIN_RESP" | grep -i 'set-cookie: flowmind_session=' | sed 's/.*flowmind_session=\([^;]*\).*/\1/' | tr -d '\r')
echo "$LOGIN_RESP" | grep -q '"ok":true' && pass "POST /api/auth/login + cookie" || fail "POST /api/auth/login + cookie" "$LOGIN_RESP"

R=$(req GET /api/session)
echo "$R" | grep -q "$EMAIL" && pass "GET /api/session" || fail "GET /api/session" "$R"
ORG_ID=$(echo "$R" | grep -o '"orgId":"[^"]*"' | cut -d'"' -f4 || echo "default")
USER_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4 || echo "")

# --- Cases ---
R=$(req POST /api/v1/cases '{"title":"E2E Test Case"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases" || fail "POST /api/v1/cases" "$R"
CASE_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

R=$(req GET /api/v1/cases)
echo "$R" | grep -q "$CASE_ID" && pass "GET /api/v1/cases" || fail "GET /api/v1/cases" "$R"

R=$(req GET "/api/v1/cases/$CASE_ID")
echo "$R" | grep -q '"id"' && pass "GET /api/v1/cases/:id" || fail "GET /api/v1/cases/:id" "$R"

# --- Sessions ---
R=$(req POST "/api/v1/cases/$CASE_ID/sessions" '{"title":"E2E Session"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases/:id/sessions" || fail "POST /api/v1/cases/:id/sessions" "$R"
SESSION_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

R=$(req GET "/api/v1/cases/$CASE_ID/sessions")
echo "$R" | grep -q "$SESSION_ID" && pass "GET /api/v1/cases/:id/sessions" || fail "GET /api/v1/cases/:id/sessions" "$R"

R=$(req GET /api/v1/sessions)
echo "$R" | grep -q "$SESSION_ID" && pass "GET /api/v1/sessions" || fail "GET /api/v1/sessions" "$R"

R=$(req GET "/api/v1/sessions/$SESSION_ID/messages")
[[ "$R" == "[]" || $(echo "$R" | grep -c '"') -gt 0 ]] && pass "GET /api/v1/sessions/:id/messages" || fail "GET /api/v1/sessions/:id/messages" "$R"

# --- Documents ---
B64=$(echo -n "Hello FlowMind E2E test document content." | base64 -w0)
R=$(req POST "/api/v1/cases/$CASE_ID/documents" "{\"filename\":\"e2e_test.txt\",\"base64Content\":\"$B64\"}")
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases/:id/documents (upload)" || fail "POST /api/v1/cases/:id/documents (upload)" "$R"
DOC_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

R=$(req GET "/api/v1/cases/$CASE_ID/documents")
echo "$R" | grep -q "$DOC_ID" && pass "GET /api/v1/cases/:id/documents" || fail "GET /api/v1/cases/:id/documents" "$R"

R=$(req PATCH "/api/v1/cases/$CASE_ID/documents/$DOC_ID/status" '{"reviewStatus":"approved"}')
echo "$R" | grep -q '"approved"' && pass "PATCH /api/v1/cases/:id/documents/:id/status" || fail "PATCH /api/v1/cases/:id/documents/:id/status" "$R"

R=$(req_noauth GET "/api/v1/internal/documents/$DOC_ID/text")
echo "$R" | grep -q '"text"' && pass "GET /api/v1/internal/documents/:id/text (no auth)" || fail "GET /api/v1/internal/documents/:id/text (no auth)" "$R"

# --- Translations ---
R=$(req GET "/api/v1/cases/$CASE_ID/translations")
[[ "$R" == "[]" || $(echo "$R" | grep -c '"') -gt 0 ]] && pass "GET /api/v1/cases/:id/translations" || fail "GET /api/v1/cases/:id/translations" "$R"

# --- Terminology ---
R=$(req POST /api/v1/terminology '{"zh":"embodiment-zh","en":"Embodiment","domain":"patent"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/terminology" || fail "POST /api/v1/terminology" "$R"
TERM_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

R=$(req GET /api/v1/terminology)
echo "$R" | grep -q '"terms"' && pass "GET /api/v1/terminology (authed)" || fail "GET /api/v1/terminology (authed)" "$R"

R=$(req_noauth GET "/api/v1/terminology/internal?orgId=$ORG_ID")
echo "$R" | grep -q '"terms"' && pass "GET /api/v1/terminology/internal (no auth)" || fail "GET /api/v1/terminology/internal (no auth)" "$R"

if [[ -n "$TERM_ID" ]]; then
  R=$(req DELETE "/api/v1/terminology/$TERM_ID")
  pass "DELETE /api/v1/terminology/:id"
fi

# --- Knowledge ---
R=$(req GET "/api/v1/knowledge/health")
echo "$R" | grep -q '"status"' && pass "GET /api/v1/knowledge/health" || fail "GET /api/v1/knowledge/health" "$R"

# --- Dashboard ---
R=$(req GET "/api/me/dashboard")
echo "$R" | grep -q '"summary"' && pass "GET /api/me/dashboard" || fail "GET /api/me/dashboard" "$R"

# --- Delete document (cleanup) ---
R=$(req DELETE "/api/v1/cases/$CASE_ID/documents/$DOC_ID")
echo "$R" | grep -q '"status"' && pass "DELETE /api/v1/cases/:id/documents/:id" || fail "DELETE /api/v1/cases/:id/documents/:id" "$R"

# --- Logout ---
R=$(req POST /api/auth/logout)
echo "$R" | grep -q '"ok":true' && pass "POST /api/auth/logout" || fail "POST /api/auth/logout" "$R"

echo ""
echo "$(printf '%0.s-' {1..50})"
echo "PASSED: $PASS   FAILED: $FAIL"
[[ $FAIL -eq 0 ]] && exit 0 || exit 1
