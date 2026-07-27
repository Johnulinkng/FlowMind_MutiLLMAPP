export const ARTIFACT_VFS_PATHS = new Set(["draft.txt", "canvas_artifacts.json", "translation_manifest.json"]);

export const CANVAS_PERSISTED_VFS_PATHS = new Set([
    "draft.txt",
    "canvas_artifacts.json",
    "opinion_response.txt",
    "claims_amendment.txt",
    "oa_stage0_reasoning_report.json",
    "oa_evidence_validation.json",
    "oa_stage0_context.json",
    "oa_response_matrix.json",
    "oa_case_validation.json",
    "oa_derived_facts.json",
    "oa_claim_amendment_plan.json",
    "oa_final_quality_review.json",
    "oa_argument_draft.md",
    "oa_claim_amendment.md",
    "source.txt",
    "facts.txt",
    "segments.json",
    "draft_segments.json",
    "translation_manifest.json",
    "translation_report.json",
    "translation_reconciliation.json",
    "translation_layout.json",
    "translation_edits.json",
    "translation_qa_versions.json",
    "translation_review_items.json"
]);

export function isCanvasPersistedVfsPath(path: string): boolean {
    return CANVAS_PERSISTED_VFS_PATHS.has(path)
        || path.startsWith("translations/")
        || path.startsWith("oa_quality_input_")
        || path.startsWith("oa_quality_revision_")
        || path.startsWith("oa_quality_review_");
}
