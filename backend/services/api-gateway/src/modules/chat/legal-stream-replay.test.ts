import { strict as assert } from "node:assert";
import { test } from "node:test";

import type {
  StoredMessage,
  StoredWorkflowTask,
  StoredWorkflowTaskCheckpoint,
} from "../storage/store.service";
import {
  buildFinalTaskLifecycleEvents,
  buildTerminalTaskReplayEvents,
  discardReusableTranslationArtifacts,
  shouldPublishWorkflowCompletion,
  shouldRunTerminologyPreflight,
  TRANSLATION_FRESH_SOURCE_MARKER_PATH,
} from "./legal-stream.controller";

test("terminal task replay restores reply, trace snapshot, and canvas checkpoints", () => {
  const task = {
    id: "task_fast_chat",
    status: "success",
    sessionId: "session_1",
    caseId: "case_1",
    stages: { reply_generation: { status: "success" } },
  } as unknown as StoredWorkflowTask;
  const assistantMessage = {
    role: "assistant",
    content: "这是已经落库的有效回复。\n\n__DRAFT_READY__\n__INTENT__:translation",
  } as StoredMessage;
  const checkpoints = [{
    path: "draft.txt",
    content: "translated body",
  }] as StoredWorkflowTaskCheckpoint[];

  const events = buildTerminalTaskReplayEvents(task, assistantMessage, checkpoints);
  assert.deepEqual(events.map(event => event.type), [
    "task_snapshot",
    "case_created",
    "canvas_intent",
    "vfs_update",
    "reply_chunk",
    "done",
  ]);
  assert.equal(events.find(event => event.type === "reply_chunk")?.data.text, "这是已经落库的有效回复。");
  assert.equal(events.find(event => event.type === "vfs_update")?.data.content, "translated body");
  assert.equal(events.at(-1)?.data.taskStatus, "success");
});

test("large or multi-document translations do not block on terminology preflight", () => {
  assert.equal(shouldRunTerminologyPreflight(1, 24_000), true);
  assert.equal(shouldRunTerminologyPreflight(1, 130_000), false);
  assert.equal(shouldRunTerminologyPreflight(2, 8_000), false);
});

test("a new translation task drops prior translation output but keeps unrelated canvas state", () => {
  const files = discardReusableTranslationArtifacts({
    "source.txt": "old source",
    "draft.txt": "old draft",
    "draft_segments.json": "{}",
    "translations/doc_1/segments.json": "[]",
    "canvas_artifacts.json": "{\"artifacts\":[]}",
    "oa_response_matrix.json": "{}",
  });

  assert.deepEqual(files, {
    "canvas_artifacts.json": "{\"artifacts\":[]}",
    "oa_response_matrix.json": "{}",
  });
  assert.equal(TRANSLATION_FRESH_SOURCE_MARKER_PATH.startsWith(".runtime/"), true);
});

test("structured terminal translation replay omits duplicate flat source and draft files", () => {
  const task = { id: "task_structured", status: "success" } as StoredWorkflowTask;
  const checkpoints = [
    { path: "source.txt", content: "duplicated source" },
    { path: "segments.json", content: "[{\"id\":\"seg_1\",\"source\":\"source\"}]" },
    { path: "draft.txt", content: "duplicated target" },
    { path: "draft_segments.json", content: "{\"seg_1\":{\"target\":\"target\"}}" },
  ] as StoredWorkflowTaskCheckpoint[];
  const replayedPaths = buildTerminalTaskReplayEvents(task, null, checkpoints)
    .filter(event => event.type === "vfs_update")
    .map(event => event.data.path);
  assert.deepEqual(replayedPaths, ["segments.json", "draft_segments.json"]);
});

test("failed workflow attempts never publish or replay a completed assistant answer", () => {
  assert.equal(shouldPublishWorkflowCompletion(null), true);
  assert.equal(shouldPublishWorkflowCompletion({ code: "SEGMENT_MISMATCH", message: "3 segments missing" }), false);

  const task = {
    id: "task_failed_translation",
    status: "failed",
    stages: { translation: { status: "failed" } },
  } as unknown as StoredWorkflowTask;
  const staleAssistantMessage = {
    role: "assistant",
    content: "已为您完成翻译。\n\n__DRAFT_READY__\n__INTENT__:translation",
  } as StoredMessage;

  const events = buildTerminalTaskReplayEvents(task, staleAssistantMessage, []);
  assert.equal(events.some(event => event.type === "reply_chunk"), false);
  assert.equal(events.some(event => event.type === "canvas_intent"), false);
  assert.equal(events.find(event => event.type === "agent_status")?.data.status, "error");
});

test("final lifecycle events close ordinary chat only after the persisted task succeeds", () => {
  const task = {
    id: "task_fast_chat",
    status: "success",
    attempt: 1,
    maxAttempts: 3,
  } as StoredWorkflowTask;

  const events = buildFinalTaskLifecycleEvents(task);

  assert.deepEqual(events.map(event => event.type), ["task_snapshot", "done"]);
  assert.equal(events[0]?.data.task.status, "success");
  assert.deepEqual(events.at(-1)?.data, {
    taskId: "task_fast_chat",
    taskStatus: "success",
  });
});

test("final lifecycle events tell reattached clients to continue retryable tasks", () => {
  const task = {
    id: "task_translation_retry",
    status: "retryable",
    attempt: 2,
    maxAttempts: 3,
  } as StoredWorkflowTask;

  const events = buildFinalTaskLifecycleEvents(task);

  assert.deepEqual(events.map(event => event.type), [
    "task_snapshot",
    "task_retrying",
    "done",
  ]);
  assert.equal(events[1]?.data.retryAfterMs, 1500);
  assert.equal(events.at(-1)?.data.taskStatus, "retryable");
});
