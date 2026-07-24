import { strict as assert } from "node:assert";
import { test } from "node:test";

import { AgentBus } from "./agent-bus";

test("AgentBus keeps a compact authoritative replay for long translations", () => {
  const bus = new AgentBus("thread_replay");
  bus.emit("event", { type: "segment_parsed", data: { total: 100, segmentsMeta: [] } });
  bus.emit("event", { type: "segment_translated", data: { id: "seg_0001", target: "one" } });
  bus.emit("event", { type: "translation_prompt_audit", data: { batchId: "batch_001" } });
  bus.emit("event", { type: "vfs_patch", data: { path: "draft_segments.json", baseRevision: 0, revision: 1, operations: [] } });
  bus.emit("event", { type: "vfs_update", data: { path: "draft_segments.json", content: "old" } });
  bus.emit("event", { type: "task_checkpoint", data: { path: "draft_segments.json", byteLength: 10 } });
  bus.emit("event", { type: "translation_progress", data: { done: 1, total: 100, percent: 1 } });
  bus.emit("event", { type: "vfs_update", data: { path: "draft_segments.json", content: "latest" } });
  bus.emit("event", { type: "task_checkpoint", data: { path: "draft_segments.json", byteLength: 20 } });
  bus.emit("event", { type: "translation_progress", data: { done: 50, total: 100, percent: 50 } });

  assert.equal(bus.eventCache.some(event => event.type === "segment_translated"), false);
  assert.equal(bus.eventCache.some(event => event.type === "translation_prompt_audit"), false);
  assert.equal(bus.eventCache.some(event => event.type === "vfs_patch"), false);
  assert.equal(bus.eventCache.filter(event => event.type === "vfs_update").length, 1);
  assert.equal(bus.eventCache.find(event => event.type === "vfs_update")?.data.content, "latest");
  assert.equal(bus.eventCache.filter(event => event.type === "task_checkpoint").length, 1);
  assert.equal(bus.eventCache.find(event => event.type === "task_checkpoint")?.data.byteLength, 20);
  assert.equal(bus.eventCache.filter(event => event.type === "translation_progress").length, 1);
  assert.equal(bus.eventCache.find(event => event.type === "translation_progress")?.data.done, 50);
});
