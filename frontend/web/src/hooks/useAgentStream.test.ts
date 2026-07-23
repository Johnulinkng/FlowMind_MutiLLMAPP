import { strict as assert } from "node:assert";
import { test } from "node:test";

import { applyEvent, INITIAL_STATE } from "./useAgentStream";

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
  };

  const next = applyEvent(previous, {
    type: "task_retrying",
    data: { taskId: "task_1", attempt: 1, maxAttempts: 3 },
  });

  assert.equal(next.isStreaming, true);
  assert.equal(next.agentStatus, "supervisor");
  assert.equal(next.visibleReply, "");
  assert.equal(next.vfsFiles["draft.txt"], "checkpoint draft");
  assert.equal(next.currentStage?.status, "running");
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
