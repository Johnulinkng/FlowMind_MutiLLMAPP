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
set_value GEMINI_FILE_TRANSPORT inline
set_value GEMINI_INLINE_PDF_DPI 72
set_value GEMINI_INLINE_TIMEOUT_MS 180000
set_value DOCUMENT_VISION_FALLBACK_TIMEOUT_MS 45000
set_value DOCUMENT_VISION_FALLBACK_CONCURRENCY 2
set_value DOCUMENT_VISION_FALLBACK_ATTEMPTS 2
set_value DOCUMENT_VISION_FALLBACK_BUDGET_MS 300000
set_value DOCUMENT_VISION_FALLBACK_FAILURE_THRESHOLD 2
# The 26-page scanned-patent acceptance observed three otherwise successful
# single-page layout responses crossing 60s; 90s avoids wasteful duplicate calls.
set_value GEMINI_LAYOUT_TIMEOUT_MS 90000
set_value GEMINI_OCR_THINKING_BUDGET 0
set_value TRANSLATION_BATCH_CONCURRENCY 3

printf 'Aligned OCR and translation runtime tuning in %s\n' "$env_file"
