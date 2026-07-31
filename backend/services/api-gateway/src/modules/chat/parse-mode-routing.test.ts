import assert = require("node:assert/strict");
import test = require("node:test");

import { resolveBusinessParseMode } from "./parse-mode-routing";

test("only translation uses exact structural OCR", () => {
    assert.equal(resolveBusinessParseMode("translation"), "exact");
    assert.equal(resolveBusinessParseMode("patent_oa_strategy"), "default");
    assert.equal(resolveBusinessParseMode("patent_oa_draft"), "default");
    assert.equal(resolveBusinessParseMode("document_drafting"), "default");
    assert.equal(resolveBusinessParseMode("canvas_paragraph_revision"), "default");
    assert.equal(resolveBusinessParseMode("other"), "default");
});
