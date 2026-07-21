import { strict as assert } from "node:assert";
import { test } from "node:test";

import type {
  StoredMessage,
  StoredWorkflowTask,
  StoredWorkflowTaskCheckpoint,
} from "../storage/store.service";
import { buildTerminalTaskReplayEvents, shouldRunTerminologyPreflight } from "./legal-stream.controller";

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
