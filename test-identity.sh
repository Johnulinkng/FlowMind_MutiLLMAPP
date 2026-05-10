curl -s https://us.novaiapi.com/v1/messages \
  -H "x-api-key: sk-tdUVynWYokB9cupA1OcZ9KDarWVmqGLW418eJUeHqq9r3oWv" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model": "claude-sonnet-4-6", "max_tokens": 100, "messages": [{"role": "user", "content": "What is your exact model version? Only output the model version name."}]}'
