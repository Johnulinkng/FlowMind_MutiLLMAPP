export const ARTIFACT_VFS_PATHS = new Set(["draft.txt", "canvas_artifacts.json", "translation_manifest.json"]);

export const CANVAS_PERSISTED_VFS_PATHS = new Set([
    "draft.txt",
    "canvas_artifacts.json",
    "opinion_response.txt",
    "claims_amendment.txt",
    "oa_stage0_reasoning_report.json",
    "oa_stage0_context.json",
    "oa_response_matrix.json",
    "oa_case_validation.json",
    "oa_claim_amendment_plan.json",
    "oa_final_quality_review.json",
    "source.txt",
    "facts.txt",
    "segments.json",
    "draft_segments.json",
    "translation_manifest.json",
    "translation_edits.json"
]);

export function isCanvasPersistedVfsPath(path: string): boolean {
    return CANVAS_PERSISTED_VFS_PATHS.has(path) || path.startsWith("translations/");
}
