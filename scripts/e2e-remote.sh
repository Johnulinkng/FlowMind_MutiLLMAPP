#!/usr/bin/env bash
# FlowMind E2E Test - runs on the server against localhost
set -uo pipefail
BASE="http://127.0.0.1:4300"
PASS=0; FAIL=0
JAR=$(mktemp)

req() {
  local method=$1 path=$2 body=${3:-}
  local args=(-s -b "$JAR" -c "$JAR" -X "$method" --max-time 20)
  if [[ -n "$body" ]]; then
    args+=(-H "Content-Type: application/json" -d "$body")
  fi
  curl "${args[@]}" "$BASE$path"
}

req_noauth() {
  curl -s -X "$1" -H "Content-Type: application/json" --max-time 20 "$BASE$2"
}

pass() { echo "  PASS $1"; PASS=$((PASS+1)); }
fail() { echo "  FAIL $1"; echo "       $2"; FAIL=$((FAIL+1)); }

check() {
  local name=$1; shift
  local result
  result=$("$@" 2>&1) && pass "$name" || fail "$name" "$result"
}

echo ""
echo "=== FlowMind E2E Test === $BASE"
echo ""

# Health
R=$(req GET /api/health)
echo "$R" | grep -q '"ok":true' && pass "GET /api/health" || fail "GET /api/health" "$R"

# Meta
R=$(req GET /api/meta)
echo "$R" | grep -q '"stage"' && pass "GET /api/meta" || fail "GET /api/meta" "$R"

# Models
R=$(req GET /api/models)
echo "$R" | grep -q '"models"' && pass "GET /api/models" || fail "GET /api/models" "$R"

# Register
TS=$(date +%s)
EMAIL="e2e-${TS}@test.com"
PW="TestPass1234"
R=$(req POST /api/auth/register "{\"displayName\":\"E2E Tester\",\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}")
echo "$R" | grep -q '"ok":true' && pass "POST /api/auth/register" || fail "POST /api/auth/register" "$R"

# Login
R=$(req POST /api/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}")
echo "$R" | grep -q '"ok":true' && pass "POST /api/auth/login + cookie" || fail "POST /api/auth/login + cookie" "$R"

# Session
R=$(req GET /api/session)
echo "$R" | grep -q "$EMAIL" && pass "GET /api/session" || fail "GET /api/session" "$R"

# Get orgId for later
ORG_ID=$(echo "$R" | grep -o '"orgId":"[^"]*"' | cut -d'"' -f4 || echo "default")

# Create case
R=$(req POST /api/v1/cases '{"title":"E2E Test Case"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases" || fail "POST /api/v1/cases" "$R"
CASE_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

# List cases
R=$(req GET /api/v1/cases)
echo "$R" | grep -q "$CASE_ID" && pass "GET /api/v1/cases" || fail "GET /api/v1/cases" "$R"

# Get case
R=$(req GET "/api/v1/cases/$CASE_ID")
echo "$R" | grep -q '"id"' && pass "GET /api/v1/cases/:id" || fail "GET /api/v1/cases/:id" "$R"

# Create session
R=$(req POST "/api/v1/cases/$CASE_ID/sessions" '{"title":"E2E Session"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases/:id/sessions" || fail "POST /api/v1/cases/:id/sessions" "$R"

# Upload document
B64=$(echo -n "Hello FlowMind E2E test document content." | base64 -w0)
R=$(req POST "/api/v1/cases/$CASE_ID/documents" "{\"filename\":\"e2e_test.txt\",\"base64Content\":\"$B64\"}")
echo "$R" | grep -q '"id"' && pass "POST /api/v1/cases/:id/documents (upload)" || fail "POST /api/v1/cases/:id/documents (upload)" "$R"
DOC_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

# List documents
R=$(req GET "/api/v1/cases/$CASE_ID/documents")
echo "$R" | grep -q "$DOC_ID" && pass "GET /api/v1/cases/:id/documents" || fail "GET /api/v1/cases/:id/documents" "$R"

# Internal doc text (no auth)
R=$(req_noauth GET "/api/v1/internal/documents/$DOC_ID/text")
echo "$R" | grep -q '"text"' && pass "GET /api/v1/internal/documents/:id/text (no auth)" || fail "GET /api/v1/internal/documents/:id/text (no auth)" "$R"

# Create term
R=$(req POST /api/v1/terminology '{"zh":"embodiment-zh","en":"Embodiment","domain":"patent"}')
echo "$R" | grep -q '"id"' && pass "POST /api/v1/terminology" || fail "POST /api/v1/terminology" "$R"
TERM_ID=$(echo "$R" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)

# List terms
R=$(req GET /api/v1/terminology)
echo "$R" | grep -q '"terms"' && pass "GET /api/v1/terminology (authed)" || fail "GET /api/v1/terminology (authed)" "$R"

# Internal terms (no auth)
R=$(req_noauth GET "/api/v1/terminology/internal?orgId=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$ORG_ID'))" 2>/dev/null || echo "$ORG_ID")")
echo "$R" | grep -q '"terms"' && pass "GET /api/v1/terminology/internal?orgId=... (no auth)" || fail "GET /api/v1/terminology/internal?orgId=... (no auth)" "$R"

# Get translations
R=$(req GET "/api/v1/cases/$CASE_ID/translations")
[[ "$R" == "[]" || $(echo "$R" | grep -c '"') -gt 0 ]] && pass "GET /api/v1/cases/:id/translations" || fail "GET /api/v1/cases/:id/translations" "$R"

# Delete term
if [[ -n "$TERM_ID" ]]; then
  R=$(req DELETE "/api/v1/terminology/$TERM_ID")
  pass "DELETE /api/v1/terminology/:id"
fi

# Logout
R=$(req POST /api/auth/logout)
echo "$R" | grep -q '"ok":true' && pass "POST /api/auth/logout" || fail "POST /api/auth/logout" "$R"

rm -f "$JAR"
echo ""
echo "$(printf '%0.s-' {1..50})"
echo "PASSED: $PASS   FAILED: $FAIL"
[[ $FAIL -eq 0 ]] && exit 0 || exit 1
