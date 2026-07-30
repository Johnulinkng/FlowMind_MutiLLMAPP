import assert = require("node:assert/strict");
import test = require("node:test");
import { getGeminiLayoutTimeoutMs } from "./gemini-file";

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
