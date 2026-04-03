#!/bin/bash
# Debug cookie handling
BASE="http://127.0.0.1:4300"
JAR=$(mktemp)

echo "=== Testing cookie flow ==="

# Register a fresh user
TS=$(date +%s)
EMAIL="debug-${TS}@test.com"
PW="TestPass1234"

echo "Registering $EMAIL..."
curl -s -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/register" \
  -H "Content-Type: application/json" \
  -d "{\"displayName\":\"Debug\",\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}"
echo ""

echo "Cookie jar after register:"
cat "$JAR"
echo ""

echo "Logging in..."
curl -sv -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"identifier\":\"$EMAIL\",\"password\":\"$PW\"}" 2>&1 | grep -E "Set-Cookie|< HTTP|ok"
echo ""

echo "Cookie jar after login:"
cat "$JAR"
echo ""

echo "Checking session..."
curl -s -c "$JAR" -b "$JAR" "$BASE/api/session"
echo ""

rm -f "$JAR"
