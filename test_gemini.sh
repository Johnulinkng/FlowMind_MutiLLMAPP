#!/bin/bash
# Test if Gemini API model is accessible
GEMINI_API_KEY=$(docker exec flowmind-agent-orchestrator printenv GEMINI_API_KEY)
MODEL="gemini-3.1-pro-preview"
echo "Testing model: $MODEL with key: ${GEMINI_API_KEY:0:10}..."
curl -s "https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${GEMINI_API_KEY}" \
  -H 'Content-Type: application/json' \
  -d '{"contents":[{"parts":[{"text":"Say hi"}]}],"generationConfig":{"maxOutputTokens":50}}' \
  --max-time 30 2>&1 | head -5
echo ""
echo "---"
echo "Also testing model listing:"
curl -s "https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}" --max-time 10 2>&1 | grep -o '"name":"models/gemini-3[^"]*"' | head -10
