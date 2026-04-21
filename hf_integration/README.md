# HF Small Model Integration Artifacts

This folder keeps integration test code and generated outputs isolated from product runtime code.

## Contents

- `run.mjs`: local API robustness probe for model catalog + chat + legal stream
- `output/`: generated JSON/Markdown reports

## Run

```bash
node hf_integration/run.mjs --base-url http://127.0.0.1:4300
```

Optional auth:

```bash
FLOWMIND_TEST_IDENTIFIER=you@example.com FLOWMIND_TEST_PASSWORD=*** node hf_integration/run.mjs
```
