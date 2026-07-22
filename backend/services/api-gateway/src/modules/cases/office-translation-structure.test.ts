import assert = require("node:assert/strict");
import test = require("node:test");
import { mammothHtmlToTranslationText, OFFICE_TRANSLATION_STYLE_MAP } from "./documents.service";
import { buildGeminiOcrGenerationConfig } from "./gemini-file";

test("patent Word styles map titles and section headings without content heuristics", () => {
    assert.deepEqual(OFFICE_TRANSLATION_STYLE_MAP, [
        "p[style-name='Spec Title'] => h1:fresh",
        "p[style-name='Spec Heading'] => h2:fresh",
        "p[style-name='Claims Heading'] => h2:fresh",
        "p[style-name='Abstract Title'] => h2:fresh",
    ]);
    assert.equal(
        mammothHtmlToTranslationText("<h1>Authentication Method</h1><h2>Technical Field</h2><p>Body text.</p>"),
        "# Authentication Method\n\n## Technical Field\n\nBody text.",
    );
});

test("Gemini OCR disables hidden thinking for deterministic transcription", () => {
    const config = buildGeminiOcrGenerationConfig();
    assert.equal(config.temperature, 0);
    assert.equal(config.thinkingConfig.thinkingBudget, 0);
    assert.equal(config.thinkingConfig.includeThoughts, false);
});
