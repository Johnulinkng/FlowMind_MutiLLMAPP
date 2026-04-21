# HF Small Model Integration Artifacts

This folder keeps integration test code and generated outputs isolated from product runtime code.

## Contents

- `run.mjs`: local API probe for model catalog + auth + chat checks
- `output/`: generated JSON/Markdown reports

## Run

```bash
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
