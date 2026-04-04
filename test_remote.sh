#!/bin/bash
curl -s -X POST -H 'Content-Type: application/json' -H 'Authorization: Bearer flowmind-litellm-master' http://localhost:4000/v1/chat/completions -d '{"model": "gemini/gemini-3.1-pro-preview", "messages": [{"role": "user", "content": "hi"}]}'
