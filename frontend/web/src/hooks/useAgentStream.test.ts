import { strict as assert } from "node:assert";
import { test } from "node:test";

import { applyEvent, INITIAL_STATE } from "./useAgentStream";

test("paragraph revision event keeps its stable translation target without creating canvas state", () => {
  const next = applyEvent(INITIAL_STATE, {
    type: "canvas_paragraph_revision",
    data: {
      revisedText: "修改后的译文",
      rationale: "表达更自然",
      context: {
        mode: "translation",
        documentId: "translations/patent/draft.txt",
        documentTitle: "专利译文",
        paragraphIndex: 6,
        paragraphText: "原译文",
        sourceText: "source paragraph",
      },
    },
  });

  assert.equal(next.canvasParagraphRevision?.context?.documentId, "translations/patent/draft.txt");
  assert.equal(next.canvasParagraphRevision?.context?.paragraphIndex, 6);
  assert.equal(next.canvasIntent, null);
  assert.deepEqual(next.vfsFiles, {});
});

test("RFC 6902 VFS deltas update large translation state only from the matching revision", () => {
  const parsed = applyEvent({
    ...INITIAL_STATE,
    segments: [
      { id: "seg_1", order: 0, type: "paragraph", source: "one" },
      { id: "seg_2", order: 1, type: "paragraph", source: "two" },
    ],
  }, {
    type: "vfs_update",
    data: { path: "draft_segments.json", content: "{}", revision: 0 },
  });
  const patched = applyEvent(parsed, {
    type: "vfs_patch",
    data: {
      path: "draft_segments.json",
      baseRevision: 0,
      revision: 1,
      operations: [{ op: "add", path: "/seg_1", value: { target: "ONE", batchId: "batch_1" } }],
    },
  });
  assert.equal(patched.draftSegments.seg_1?.target, "ONE");
  assert.equal(patched.vfsRevisions["draft_segments.json"], 1);

  const outOfOrder = applyEvent(patched, {
    type: "vfs_patch",
    data: {
      path: "draft_segments.json",
      baseRevision: 0,
      revision: 2,
      operations: [{ op: "add", path: "/seg_2", value: { target: "TWO", batchId: "batch_2" } }],
    },
  });
  assert.equal(outOfOrder, patched);
  assert.equal(outOfOrder.draftSegments.seg_2, undefined);
});

test("retryable task snapshots preserve canvas checkpoints and return to a working state", () => {
  const previous = {
    ...INITIAL_STATE,
    agentStatus: "error" as const,
    isStreaming: false,
    taskId: "task_1",
    taskStatus: "running" as const,
    error: "temporary stream error",
    vfsFiles: { "draft.txt": "checkpoint draft" },
    draft: "checkpoint draft",
    segments: [{ id: "seg_1", order: 0, type: "paragraph" as const, source: "source" }],
    draftSegments: { seg_1: { id: "seg_1", order: 0, target: "target", batchId: "batch_1" } },
  };

  const next = applyEvent(previous, {
    type: "task_snapshot",
    data: { task: { id: "task_1", status: "retryable", stages: {}, updatedAt: "2026-07-23T00:00:00.000Z" } },
  });

  assert.equal(next.isStreaming, true);
  assert.equal(next.agentStatus, "supervisor");
  assert.equal(next.error, null);
  assert.equal(next.vfsFiles["draft.txt"], "checkpoint draft");
  assert.equal(next.draftSegments.seg_1?.target, "target");
});

test("task retry discards false completion prose but keeps canvas and execution context", () => {
  const previous = {
    ...INITIAL_STATE,
    agentStatus: "error" as const,
    isStreaming: false,
    taskId: "task_1",
    taskStatus: "running" as const,
    replyChunks: ["已为您完成"],
    directReply: "已为您完成",
    visibleReply: "已为您完成",
    draft: "checkpoint draft",
    vfsFiles: { "draft.txt": "checkpoint draft" },
    processingEvents: [{ stage: "translation" as const, status: "error" as const, ts: 1 }],
    currentStage: { stage: "translation" as const, status: "error" as const, ts: 1 },
    translationError: { reason: "Segment reconciliation failed", failedSegmentIds: ["seg_1"] },
  };

  const next = applyEvent(previous, {
    type: "task_retrying",
    data: { taskId: "task_1", attempt: 1, maxAttempts: 3 },
  });

  assert.equal(next.isStreaming, true);
  assert.equal(next.agentStatus, "supervisor");
  assert.equal(next.visibleReply.includes("正在自动补齐遗漏段落"), true);
  assert.equal(next.vfsFiles["draft.txt"], "checkpoint draft");
  assert.equal(next.currentStage?.status, "running");
  assert.equal(next.translationError, null);
  assert.equal((next.statusEvents.at(-1)?.message || "").includes("完整性校验"), true);
});

test("done never closes the UI while the durable task is retryable", () => {
  const previous = {
    ...INITIAL_STATE,
    taskId: "task_1",
    taskStatus: "retryable" as const,
    agentStatus: "error" as const,
  };
  const next = applyEvent(previous, {
    type: "done",
    data: { taskId: "task_1", taskStatus: "retryable" },
  });

  assert.equal(next.isStreaming, true);
  assert.equal(next.agentStatus, "supervisor");
  assert.equal(next.taskStatus, "retryable");
});

test("failed terminal tasks close every still-running processing stage", () => {
  const previous = {
    ...INITIAL_STATE,
    taskId: "task_failed",
    taskStatus: "running" as const,
    isStreaming: true,
    agentStatus: "supervisor" as const,
    processingEvents: [
      { stage: "file_parsing" as const, status: "running" as const, ts: 1 },
      { stage: "business_processing" as const, status: "running" as const, ts: 2 },
    ],
    currentStage: { stage: "business_processing" as const, status: "running" as const, ts: 2 },
  };

  const next = applyEvent(previous, {
    type: "done",
    data: { taskId: "task_failed", taskStatus: "failed" },
  });

  assert.equal(next.isStreaming, false);
  assert.equal(next.agentStatus, "error");
  assert.deepEqual(next.processingEvents.map((stage) => stage.status), ["error", "error"]);
  assert.equal(next.currentStage?.status, "error");
});

test("ordinary chat waits for the persisted success snapshot after model-level done", () => {
  const running = {
    ...INITIAL_STATE,
    taskId: "task_fast_chat",
    taskStatus: "running" as const,
    isStreaming: true,
    agentStatus: "assistant" as const,
    visibleReply: "你好，我在这里。",
  };
  const afterModelDone = applyEvent(running, {
    type: "done",
    data: {},
  });
  assert.equal(afterModelDone.isStreaming, true);
  assert.equal(afterModelDone.agentStatus, "supervisor");

  const afterPersistedSuccess = applyEvent(afterModelDone, {
    type: "task_snapshot",
    data: {
      task: {
        id: "task_fast_chat",
        status: "success",
        stages: { reply_generation: { status: "success" } },
        updatedAt: "2026-07-23T15:54:23.358Z",
      },
    },
  });
  const completed = applyEvent(afterPersistedSuccess, {
    type: "done",
    data: { taskId: "task_fast_chat", taskStatus: "success" },
  });

  assert.equal(completed.isStreaming, false);
  assert.equal(completed.agentStatus, "done");
  assert.equal(completed.visibleReply, "你好，我在这里。");
});

test("successful terminal snapshots override stale errors from a failed attempt", () => {
  const previous = {
    ...INITIAL_STATE,
    taskId: "task_1",
    taskStatus: "retryable" as const,
    agentStatus: "error" as const,
    isStreaming: true,
    error: "Task execution is still active",
    translationError: { reason: "missing segment", failedSegmentIds: ["seg_1250"] },
  };
  const next = applyEvent(previous, {
    type: "task_snapshot",
    data: {
      task: {
        id: "task_1",
        status: "success",
        stages: { translation: { status: "success", detail: { done: 1515, total: 1515 } } },
        updatedAt: "2026-07-23T00:10:00.000Z",
      },
    },
  });

  assert.equal(next.isStreaming, false);
  assert.equal(next.agentStatus, "done");
  assert.equal(next.error, null);
  assert.equal(next.translationError, null);
  assert.equal(next.currentStage?.status, "done");
});

test("successful done event cannot inherit an earlier attempt error state", () => {
  const previous = {
    ...INITIAL_STATE,
    taskId: "task_1",
    taskStatus: "success" as const,
    agentStatus: "error" as const,
    error: "old attempt failed",
    translationError: { reason: "old attempt failed", failedSegmentIds: ["seg_1"] },
  };
  const next = applyEvent(previous, {
    type: "done",
    data: { taskId: "task_1", taskStatus: "success" },
  });

  assert.equal(next.agentStatus, "done");
  assert.equal(next.error, null);
  assert.equal(next.translationError, null);
});

test("large translations use batch checkpoints instead of per-segment map clones", () => {
  const previous = {
    ...INITIAL_STATE,
    translationProgress: { done: 500, total: 1515, percent: 33 },
  };
  const next = applyEvent(previous, {
    type: "segment_translated",
    data: { id: "seg_0501", order: 500, target: "target", batchId: "batch_20" },
  });

  assert.equal(next, previous);
});

test("large translation progress coalesces updates within the same percentage", () => {
  const previous = {
    ...INITIAL_STATE,
    translationProgress: { done: 500, total: 1515, percent: 33 },
  };
  const next = applyEvent(previous, {
    type: "translation_progress",
    data: { done: 501, total: 1515, percent: 33 },
  });

  assert.equal(next, previous);
});

test("near-complete translation progress stays at 99 percent until all segments exist", () => {
  const previous = {
    ...INITIAL_STATE,
    translationProgress: { done: 1450, total: 1472, percent: 98 },
  };
  const next = applyEvent(previous, {
    type: "translation_progress",
    data: { done: 1469, total: 1472, percent: 100 },
  });

  assert.equal(next.translationProgress?.done, 1469);
  assert.equal(next.translationProgress?.percent, 99);
});

test("retryable agent errors become a repair state with a visible chat placeholder", () => {
  const previous = {
    ...INITIAL_STATE,
    taskId: "task_1",
    agentStatus: "supervisor" as const,
    isStreaming: true,
    currentStage: { stage: "translation" as const, status: "error" as const, ts: 1 },
    processingEvents: [{ stage: "translation" as const, status: "error" as const, ts: 1 }],
    translationError: { reason: "missing segments", failedSegmentIds: ["seg_1426"] },
  };
  const next = applyEvent(previous, {
    type: "agent_status",
    data: { agent: "system", status: "error", retryable: true, message: "Segment count mismatch" },
  });

  assert.equal(next.agentStatus, "supervisor");
  assert.equal(next.error, null);
  assert.equal(next.currentStage?.status, "running");
  assert.equal(next.processingEvents[0]?.status, "running");
  assert.equal(next.translationError, null);
  assert.equal(next.visibleReply.includes("正在自动补齐遗漏段落"), true);
  assert.equal(next.statusEvents.at(-1)?.status, "working");
});
