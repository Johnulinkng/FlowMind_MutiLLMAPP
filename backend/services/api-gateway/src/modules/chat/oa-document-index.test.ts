import * as assert from "node:assert";
import { test } from "node:test";

import { buildOaEvidenceIndex, shouldBlockOaGeneration } from "./oa-document-index";

test("builds page and section indices without discarding document text", () => {
    const text = "<§§FM_PAGE:1§§>\n第一章 总则\n正文A\n<§§FM_PAGE:2§§>\n二、审查意见\n正文B";
    const result = buildOaEvidenceIndex(
        ["doc_1"],
        [{ docId: "doc_1", filename: "oa.pdf", text, parseMode: "exact" }],
        [],
    );
    assert.strictEqual(result.coverage.status, "success");
    assert.strictEqual(result.documentIndex[0]?.charCount, text.length);
    assert.deepStrictEqual(result.documentIndex[0]?.pages.map(page => page.pageNumber), [1, 2]);
    assert.ok((result.documentIndex[0]?.sections.length || 0) >= 2);
});

test("marks incomplete attachment coverage as degraded", () => {
    const result = buildOaEvidenceIndex(
        ["doc_1", "doc_2"],
        [{ docId: "doc_1", filename: "oa.pdf", text: "OA", parseMode: "exact" }],
        [],
    );
    assert.strictEqual(result.coverage.status, "degraded");
    assert.strictEqual(result.coverage.allAttachmentsCovered, false);
    assert.strictEqual(result.coverage.failures[0]?.docId, "doc_2");
});

test("blocks OA generation when no attachment produced readable text", () => {
    const result = buildOaEvidenceIndex(
        ["doc_1", "doc_2"],
        [],
        [
            { docId: "doc_1", filename: "oa.pdf", code: "TEXT_EXTRACTION_FAILED", message: "timeout" },
            { docId: "doc_2", filename: "d1.pdf", code: "TEXT_EXTRACTION_FAILED", message: "timeout" },
        ],
    );
    assert.strictEqual(result.coverage.status, "failed");
    assert.strictEqual(result.coverage.readableDocumentCount, 0);
    assert.strictEqual(shouldBlockOaGeneration(result.coverage), true);
});

test("allows OA generation with review when at least one attachment is readable", () => {
    const result = buildOaEvidenceIndex(
        ["doc_1", "doc_2"],
        [{ docId: "doc_1", filename: "oa.pdf", text: "readable OA text", parseMode: "default" }],
        [{ docId: "doc_2", filename: "d1.pdf", code: "TEXT_EXTRACTION_FAILED", message: "timeout" }],
    );
    assert.strictEqual(result.coverage.status, "degraded");
    assert.strictEqual(shouldBlockOaGeneration(result.coverage), false);
});
