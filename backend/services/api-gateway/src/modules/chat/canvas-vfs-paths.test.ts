import assert = require("node:assert/strict");
import test = require("node:test");
import { ARTIFACT_VFS_PATHS, CANVAS_PERSISTED_VFS_PATHS, isCanvasPersistedVfsPath } from "./canvas-vfs-paths";

test("canvas persisted VFS paths include artifacts and OA dual docs", () => {
    assert.equal(ARTIFACT_VFS_PATHS.has("draft.txt"), true);
    assert.equal(ARTIFACT_VFS_PATHS.has("canvas_artifacts.json"), true);

    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("canvas_artifacts.json"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("opinion_response.txt"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("claims_amendment.txt"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("translation_manifest.json"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("translation_report.json"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("translation_reconciliation.json"), true);
    assert.equal(CANVAS_PERSISTED_VFS_PATHS.has("translation_layout.json"), true);
    assert.equal(isCanvasPersistedVfsPath("translations/doc_1/draft.txt"), true);
    assert.equal(isCanvasPersistedVfsPath("translations/doc_1/translation_layout.json"), true);
});
