# HF Small Model Integration Artifacts

This folder keeps integration test code and generated outputs isolated from product runtime code.

## Contents

- `run.mjs`: local API probe for model catalog + auth + chat checks
- `output/`: generated JSON/Markdown reports

## Run

```bash
FLOWMIND_TEST_IDENTIFIER=hf_tester@flowmind.local \
FLOWMIND_TEST_PASSWORD=password1234 \
node hf_integration/run.mjs --base-url http://127.0.0.1:4300
```

Recommended auth (required for `/api/chat` checks):

```bash
FLOWMIND_TEST_IDENTIFIER=you@example.com FLOWMIND_TEST_PASSWORD=*** node hf_integration/run.mjs
```

## What It Verifies

- `/api/models` is reachable
- model aliases include:
  - `internlm-law-7b`
  - `unilaw-r1-7b`
  - `qwen-hf-7b`
- auth login result (if credentials are provided)
- chat route for:
  - `legal-supervisor`
  - `internlm-law-7b`
  - `unilaw-r1-7b`
  - `qwen-hf-7b`

## Production Call Path

FlowMind does not call Hugging Face directly from business code.

Runtime path:

1. Client calls `POST /api/chat` with a FlowMind model id.
2. API Gateway resolves model id from `model-catalog.ts`.
3. API Gateway forwards to LiteLLM.
4. LiteLLM routes to Hugging Face Router based on alias mapping in `gateways/litellm/flowmind_proxy.yaml`.

## API Examples (Production Style)

### 1) Login and keep session cookie

```bash
BASE=http://127.0.0.1:4300
COOKIE_JAR=/tmp/flowmind_cookie.txt

curl -s -c "$COOKIE_JAR" -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"identifier":"hf_tester@flowmind.local","password":"password1234"}'
```

### 2) Call chat with a HF-backed model (`qwen-hf-7b`)

```bash
BASE=http://127.0.0.1:4300
COOKIE_JAR=/tmp/flowmind_cookie.txt

curl -s -b "$COOKIE_JAR" -X POST "$BASE/api/chat" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen-hf-7b",
    "prompt": "请用一句话说明合同违约责任。"
  }'
```

### 3) JavaScript `fetch` example

```js
const baseUrl = "http://127.0.0.1:4300";

// 1) Login
const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    identifier: "hf_tester@flowmind.local",
    password: "password1234"
  })
});

const setCookie = loginRes.headers.get("set-cookie") || "";
const cookie = setCookie.split(";", 1)[0];

// 2) Chat
const chatRes = await fetch(`${baseUrl}/api/chat`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Cookie: cookie
  },
  body: JSON.stringify({
    model: "qwen-hf-7b",
    prompt: "请用一句话说明合同违约责任。"
  })
});

console.log(await chatRes.json());
```

## Model Availability Notes

- `qwen-hf-7b`: currently validated on your environment.
- `internlm-law-7b` and `unilaw-r1-7b`: currently registered in catalog, but upstream deployment is not unavailable.
- To check what your Hugging Face token can use:

```bash
curl -s https://router.huggingface.co/v1/models \
  -H "Authorization: Bearer $HUGGINGFACE_API_KEY" | jq -r '.data[].id'
```
