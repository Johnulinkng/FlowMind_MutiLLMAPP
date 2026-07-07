import assert = require("node:assert/strict");
import test = require("node:test");
import { selectAttachmentDocIdsForTranslation, uniqueDocIds } from "./translation-attachment-scope";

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
