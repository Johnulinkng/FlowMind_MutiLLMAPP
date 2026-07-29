#!/usr/bin/env bash
set -euo pipefail

env_file="${1:-.env}"
touch "$env_file"

set_value() {
  key="$1"
  value="$2"
  if grep -q "^${key}=" "$env_file"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$env_file"
  else
    printf '%s=%s\n' "$key" "$value" >> "$env_file"
  fi
}

set_value DOCUMENT_OCR_GLOBAL_CONCURRENCY 3
set_value EXACT_LAYOUT_OCR_BATCH_SIZE 1
set_value EXACT_LAYOUT_OCR_CONCURRENCY 3
set_value EXACT_LAYOUT_OCR_RETRIES 2
set_value EXACT_LAYOUT_OCR_RECOVERY_RETRIES 2
set_value EXACT_PAGED_OCR_CONCURRENCY 3
set_value GEMINI_INLINE_TIMEOUT_MS 45000
set_value GEMINI_LAYOUT_TIMEOUT_MS 60000
set_value GEMINI_OCR_THINKING_BUDGET 0
set_value TRANSLATION_BATCH_CONCURRENCY 3

printf 'Aligned test OCR and translation runtime tuning in %s\n' "$env_file"
