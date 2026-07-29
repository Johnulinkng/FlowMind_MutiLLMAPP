import assert = require("node:assert/strict");
import test = require("node:test");
import {
    resolveTranslationSourceScope,
    selectAttachmentDocIdsForTranslation,
    uniqueDocIds,
} from "./translation-attachment-scope";

test("translation attachment scope prefers current-turn uploads", () => {
    const selected = selectAttachmentDocIdsForTranslation(
        ["new_doc"],
        ["new_doc", "old_oa", "old_prior_art"]
    );

    assert.deepEqual(selected, ["new_doc"]);
});

test("translation attachment scope can fall back to historical documents", () => {
    const selected = selectAttachmentDocIdsForTranslation(
        [],
        ["old_oa", "old_prior_art"]
    );

    assert.deepEqual(selected, ["old_oa", "old_prior_art"]);
});

test("uniqueDocIds trims blanks and preserves first-seen order", () => {
    assert.deepEqual(uniqueDocIds([" a ", "", "b", "a", "b"]), ["a", "b"]);
});

test("current-turn uploads are the translation source truth after intent classification", () => {
    assert.equal(resolveTranslationSourceScope("inline_text", ["current_upload"]), "attached_files");
    assert.equal(resolveTranslationSourceScope("none", ["current_upload"]), "attached_files");
});

test("model source scope is retained when the current turn has no upload", () => {
    assert.equal(resolveTranslationSourceScope("inline_text", []), "inline_text");
    assert.equal(resolveTranslationSourceScope("attached_files", []), "attached_files");
    assert.equal(resolveTranslationSourceScope("unexpected", []), "none");
});
