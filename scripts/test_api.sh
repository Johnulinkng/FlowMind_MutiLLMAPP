#!/bin/bash
set -e

BASE="https://www.flowmind.love"
COOKIE_JAR="/tmp/fm_test_cookies.txt"

echo "=== [1] Login ==="
LOGIN_RESP=$(curl -s -k -c "$COOKIE_JAR" -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"1","password":"1"}')
echo "$LOGIN_RESP" | head -c 200
echo ""

# Extract cookie value for verbose checking
echo "Cookies saved:"
cat "$COOKIE_JAR"

echo ""
echo "=== [2] Check session ==="
curl -s -k -b "$COOKIE_JAR" "$BASE/api/session" | head -c 200
echo ""

echo ""
echo "=== [3] Translation Test: Simple text ==="
TRANSLATE_Q=$(python3 -c "import urllib.parse; print(urllib.parse.quote('请帮我翻译以下专利段落：本发明涉及一种基于参照物位置定位图片中目标地理位置的方法，主要步骤为：获取参照物坐标，计算目标相对位置。'))")
echo "Query encoded: $TRANSLATE_Q"
echo "Streaming response (first 2000 chars):"
curl -s -k -b "$COOKIE_JAR" -N \
  "$BASE/api/v1/legal/stream?q=$TRANSLATE_Q" \
  --max-time 60 | head -c 3000
echo ""
echo ""

echo "=== [4] Patent OA Analysis Test (text-only, no file) ==="
OA_Q=$(python3 -c "import urllib.parse; print(urllib.parse.quote('权利要求1涉及一种图像地理定位方法，审查员认为对比文件CN101655369A已公开了基于参照物位置定位图片中另一目标地理位置的技术特征。请分析该对比文件是否真正公开了该特征，区别在哪里？'))")
echo "Streaming response (first 3000 chars):"
curl -s -k -b "$COOKIE_JAR" -N \
  "$BASE/api/v1/legal/stream?q=$OA_Q" \
  --max-time 90 | head -c 4000
echo ""
echo "=== DONE ==="
