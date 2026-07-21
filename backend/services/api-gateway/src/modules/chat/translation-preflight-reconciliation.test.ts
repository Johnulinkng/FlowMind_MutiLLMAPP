import test = require("node:test");
import assert = require("node:assert/strict");
import type { TranslationSourceExtractionAudit } from "@flowmind/contracts";
import { buildTranslationSourceExtractionFailureReport } from "./translation-preflight-reconciliation";

test("translation preflight reconciliation exposes failed and policy-skipped extraction inputs", () => {
    const audit: TranslationSourceExtractionAudit = {
        version: 1,
        docId: "doc_large",
        filename: "large.docx",
        parseMode: "exact",
        strategy: "office_native_with_graphics_ocr",
        status: "failed",
        inputObjectCount: 4,
        eligibleInputCount: 3,
        completedInputIds: [],
        textDetectedInputIds: [],
        skippedByPolicyInputIds: ["graphic-object-1"],
        failedInputIds: ["graphic-object-2", "graphic-object-3", "graphic-object-4"],
        failures: [
            { inputId: "graphic-object-2", reason: "primary status 403" },
            { inputId: "graphic-object-3", reason: "not attempted: circuit breaker open" },
            { inputId: "graphic-object-4", reason: "not attempted: circuit breaker open" },
        ],
        circuitBreakerOpened: true,
        primaryStatus: 403,
        retryable: false,
        sourceCharacterCount: 413_943,
        checkedAt: "2026-07-21T00:00:00.000Z",
    };

    const report = buildTranslationSourceExtractionFailureReport({
        docId: audit.docId,
        filename: audit.filename,
        error: Object.assign(new Error("OCR incomplete"), { extractionAudit: audit }),
    });

    assert.equal(report.status, "failed");
    assert.equal(report.phase, "source_extraction");
    assert.equal(report.sourceSegmentCountKnown, false);
    assert.deepEqual(report.unresolvedExtractionInputIds, [
        "doc_large:graphic-object-2",
        "doc_large:graphic-object-3",
        "doc_large:graphic-object-4",
    ]);
    assert.deepEqual(report.skippedByExtractionPolicyInputIds, ["doc_large:graphic-object-1"]);
    assert.equal(report.sourceExtractionAudits?.[0]?.primaryStatus, 403);
});

test("translation preflight reconciliation still identifies a generic extraction failure", () => {
    const report = buildTranslationSourceExtractionFailureReport({
        docId: "doc_unknown",
        filename: "unknown.pdf",
        error: new Error("parser failed before page identities were available"),
    });

    assert.deepEqual(report.unresolvedExtractionInputIds, ["doc_unknown:source-extraction"]);
    assert.equal(report.sourceSegmentCountKnown, false);
    assert.equal(report.status, "failed");
});
