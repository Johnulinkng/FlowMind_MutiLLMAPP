import assert = require("node:assert/strict");
import test = require("node:test");
import { decideAttachmentContextDecision } from "./attachment-context-decision";

test("parseMode=default + pdf keeps file refs and injects text fallback", () => {
    const decision = decideAttachmentContextDecision({
        parseMode: "default",
        extension: ".pdf",
        uploadState: "succeeded"
    });

    assert.equal(decision.shouldInjectText, true);
    assert.equal(decision.shouldKeepGeminiFileRef, true);
});

test("parseMode=default + upload failure still injects text fallback", () => {
    const decision = decideAttachmentContextDecision({
        parseMode: "default",
        extension: ".png",
        uploadState: "failed"
    });

    assert.equal(decision.shouldInjectText, true);
    assert.equal(decision.shouldKeepGeminiFileRef, false);
});

test("parseMode=exact + image + successful upload also injects text fallback", () => {
    const decision = decideAttachmentContextDecision({
        parseMode: "exact",
        extension: ".png",
        uploadState: "succeeded"
    });

    assert.equal(decision.shouldInjectText, true);
    assert.equal(decision.shouldKeepGeminiFileRef, true);
});

test("parseMode=exact + non-doc upload failure falls back to text only", () => {
    const decision = decideAttachmentContextDecision({
        parseMode: "exact",
        extension: ".jpg",
        uploadState: "failed"
    });

    assert.equal(decision.shouldInjectText, true);
    assert.equal(decision.shouldKeepGeminiFileRef, false);
});

test("doc/docx behavior remains unchanged", () => {
    const docDecision = decideAttachmentContextDecision({
        parseMode: "default",
        extension: ".doc",
        uploadState: "skipped"
    });
    const docxDecision = decideAttachmentContextDecision({
        parseMode: "exact",
        extension: ".docx",
        uploadState: "failed"
    });

    assert.equal(docDecision.shouldInjectText, true);
    assert.equal(docDecision.shouldKeepGeminiFileRef, false);
    assert.equal(docxDecision.shouldInjectText, true);
    assert.equal(docxDecision.shouldKeepGeminiFileRef, false);
});
