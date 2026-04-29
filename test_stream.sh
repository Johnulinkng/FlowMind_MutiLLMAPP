#!/bin/bash
# Login and get cookie
curl -s -c /tmp/cookie.txt -X POST 'http://127.0.0.1:4300/api/v1/auth/login' \
  -H 'Content-Type: application/json' \
  -d '{"email":"hans@flowmind.love","password":"admin123"}' 2>&1

echo "---"

# Test stream
curl -s -b /tmp/cookie.txt -N 'http://127.0.0.1:4300/api/v1/legal/stream?q=hello' --max-time 60 2>&1 | head -30
