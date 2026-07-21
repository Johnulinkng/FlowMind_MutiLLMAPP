import * as assert from "node:assert/strict";
import { test } from "node:test";

import { WorkflowTaskService } from "./workflow-task.service";

test("running stage writes cannot overwrite a terminal stage from the same attempt", async () => {
  let updateFilter: Record<string, unknown> | null = null;
  const store: any = {
    workflowTasks: {
      findOne: async () => ({ attempt: 2 }),
      updateOne: async (filter: Record<string, unknown>) => {
        updateFilter = filter;
        return { modifiedCount: 0 };
      },
    },
  };
  const service = new WorkflowTaskService(store);

  await service.updateStage("task_1", "file_parsing", "running", { done: 1, total: 1 });

  assert.ok(updateFilter);
  const alternatives = (updateFilter as any).$or as Array<Record<string, any>>;
  assert.equal(alternatives.length, 3);
  assert.deepEqual(alternatives[1]!["stages.file_parsing.status"].$nin, ["success", "degraded", "failed", "review_required", "cancelled"]);
  assert.equal(alternatives[2]!["stages.file_parsing.attempt"].$lt, 2);
});

test("terminal stage writes remain accepted without the stale-running guard", async () => {
  let updateFilter: Record<string, unknown> | null = null;
  const store: any = {
    workflowTasks: {
      findOne: async () => ({ attempt: 1 }),
      updateOne: async (filter: Record<string, unknown>) => {
        updateFilter = filter;
        return { modifiedCount: 0 };
      },
    },
  };
  const service = new WorkflowTaskService(store);

  await service.updateStage("task_1", "file_parsing", "success", { done: 1, total: 1 });

  assert.ok(updateFilter);
  assert.equal((updateFilter as any).$or, undefined);
});

test("cancelling a task closes every running child stage", async () => {
  const task: any = {
    id: "task_cancel",
    status: "running",
    stages: {
      file_parsing: { status: "success", attempt: 1 },
      translation: { status: "running", attempt: 1, startedAt: "2026-07-21T00:00:00.000Z" },
      qa: { status: "running", attempt: 1, startedAt: "2026-07-21T00:01:00.000Z" },
    },
  };
  const events: any[] = [];
  const store: any = {
    workflowTasks: {
      findOne: async () => task,
      updateOne: async (_filter: any, update: any) => {
        if (update?.$set?.status === "cancelled") task.status = "cancelled";
        for (const [key, value] of Object.entries(update?.$set || {})) {
          const match = key.match(/^stages\.([^.]+)\.(status|finishedAt|error)$/);
          if (match) task.stages[match[1]!][match[2]!] = value;
        }
        return { modifiedCount: 1 };
      },
    },
    workflowTaskEvents: {
      find: () => ({ sort: () => ({ limit: () => ({ next: async () => events.at(-1) }) }) }),
      insertOne: async (event: any) => { events.push(event); },
    },
  };
  const service = new WorkflowTaskService(store);

  await service.cancel(task.id);

  assert.equal(task.status, "cancelled");
  assert.equal(task.stages.file_parsing.status, "success");
  assert.equal(task.stages.translation.status, "cancelled");
  assert.equal(task.stages.qa.status, "cancelled");
  assert.equal(task.stages.translation.error.code, "WORKFLOW_CANCELLED");
  assert.deepEqual(events.map(event => event.type), ["task_stage", "task_stage", "task_status"]);
});
