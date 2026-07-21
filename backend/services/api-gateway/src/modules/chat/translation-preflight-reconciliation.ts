import type { TranslationReconciliationReport, TranslationSourceExtractionAudit } from "@flowmind/contracts";

export function buildTranslationSourceExtractionFailureReport(input: {
    docId: string;
    filename: string;
    error: any;
    completedAudits?: TranslationSourceExtractionAudit[];
}): TranslationReconciliationReport {
    const errorAudit = input.error?.extractionAudit as TranslationSourceExtractionAudit | undefined;
    const sourceExtractionAudits = [
        ...(input.completedAudits || []).filter(audit => audit.docId !== input.docId),
        ...(errorAudit ? [errorAudit] : []),
    ];
    const unresolvedExtractionInputIds = errorAudit?.failedInputIds.length
        ? errorAudit.failedInputIds.map(inputId => `${input.docId}:${inputId}`)
        : [`${input.docId}:source-extraction`];
    const skippedByExtractionPolicyInputIds = sourceExtractionAudits.flatMap(audit =>
        audit.skippedByPolicyInputIds.map(inputId => `${audit.docId}:${inputId}`)
    );

    return {
        version: 1,
        status: "failed",
        phase: "source_extraction",
        sourceSegmentCountKnown: false,
        sourceSegmentCount: 0,
        expectedOutputSegmentCount: 0,
        plannedSegmentCount: 0,
        outputSegmentCount: 0,
        sourceSegmentIds: [],
        expectedOutputSegmentIds: [],
        outputSegmentIds: [],
        duplicateSourceSegmentIds: [],
        duplicateExpectedOutputSegmentIds: [],
        skippedByScopeSegmentIds: [],
        missingPlannedSegmentIds: [],
        unexpectedPlannedSegmentIds: [],
        duplicatePlannedSegmentIds: [],
        missingOutputSegmentIds: [],
        unexpectedOutputSegmentIds: [],
        duplicateOutputSegmentIds: [],
        sourceExtractionAudits,
        unresolvedExtractionInputIds,
        skippedByExtractionPolicyInputIds,
        error: String(input.error?.message || input.error || "Translation source extraction failed"),
        checkedAt: new Date().toISOString(),
    };
}
