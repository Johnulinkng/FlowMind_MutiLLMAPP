import assert = require("node:assert/strict");
import test = require("node:test");
import { getGeminiInlineTimeoutMs, getGeminiLayoutTimeoutMs } from "./gemini-file";

test("whole-document inline OCR allows enough time for long OA PDFs", () => {
    const previous = process.env.GEMINI_INLINE_TIMEOUT_MS;
    try {
        delete process.env.GEMINI_INLINE_TIMEOUT_MS;
        assert.equal(getGeminiInlineTimeoutMs(), 180_000);

        process.env.GEMINI_INLINE_TIMEOUT_MS = "240000";
        assert.equal(getGeminiInlineTimeoutMs(), 240_000);
    } finally {
        if (previous === undefined) delete process.env.GEMINI_INLINE_TIMEOUT_MS;
        else process.env.GEMINI_INLINE_TIMEOUT_MS = previous;
    }
});

test("layout OCR timeout leaves headroom for observed slow single-page responses", () => {
    const previous = process.env.GEMINI_LAYOUT_TIMEOUT_MS;
    try {
        delete process.env.GEMINI_LAYOUT_TIMEOUT_MS;
        assert.equal(getGeminiLayoutTimeoutMs(), 90_000);

        process.env.GEMINI_LAYOUT_TIMEOUT_MS = "120000";
        assert.equal(getGeminiLayoutTimeoutMs(), 120_000);
    } finally {
        if (previous === undefined) delete process.env.GEMINI_LAYOUT_TIMEOUT_MS;
        else process.env.GEMINI_LAYOUT_TIMEOUT_MS = previous;
    }
});
