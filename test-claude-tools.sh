curl -X POST http://172.18.0.6:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [
      {
        "role": "user",
        "content": "Please generate a structured artifact about the history of Rome using the write_canvas_artifacts tool."
      }
    ],
    "tools": [
      {
        "type": "function",
        "function": {
          "name": "write_canvas_artifacts",
          "description": "Writes structured artifacts.",
          "parameters": {
            "type": "object",
            "properties": {
              "intent": { "type": "string" },
              "artifacts": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "title": { "type": "string" },
                    "content": { "type": "string" }
                  }
                }
              }
            },
            "required": ["intent", "artifacts"]
          }
        }
      }
    ],
    "tool_choice": "auto"
  }'
