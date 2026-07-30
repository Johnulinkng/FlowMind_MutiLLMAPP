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

test("running stage heartbeat preserves the original stage start time", async () => {
  let updateDocument: Record<string, any> | null = null;
  const startedAt = "2026-07-21T00:00:00.000Z";
  const store: any = {
    workflowTasks: {
      findOne: async () => ({
        attempt: 2,
        stages: {
          translation: { status: "running", attempt: 2, startedAt },
        },
      }),
      updateOne: async (_filter: Record<string, unknown>, update: Record<string, any>) => {
        updateDocument = update;
        return { modifiedCount: 0 };
      },
    },
  };
  const service = new WorkflowTaskService(store);

  await service.updateStage("task_1", "translation", "running", { done: 20, total: 187 });

  assert.ok(updateDocument);
  const stage = (updateDocument as any).$set["stages.translation"];
  assert.equal(stage.startedAt, startedAt);
  assert.equal(stage.attempt, 2);
  assert.equal(typeof stage.heartbeatAt, "string");
  assert.deepEqual(stage.detail, { done: 20, total: 187 });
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

test("bootstrap repairs a successful exact translation falsely degraded by an unclosed OCR heartbeat", async () => {
  const task: any = {
    id: "task_translation_ocr",
    status: "degraded",
    outcome: {
      status: "success",
      unresolvedStages: ["ocr"],
      stageFinalization: "degraded_missing_terminal_event",
    },
    stages: {
      file_parsing: { status: "success", attempt: 1 },
      ocr: {
        status: "degraded",
        attempt: 1,
        error: { code: "STAGE_TERMINATED_WITHOUT_FINAL_EVENT", message: "missing terminal event" },
      },
      translation: { status: "success", attempt: 1 },
    },
    finishedAt: "2026-07-30T10:18:23.000Z",
  };
  const events: any[] = [];
  const store: any = {
    workflowTasks: {
      find: () => ({ limit: () => ({ toArray: async () => [task] }) }),
      updateOne: async (_filter: any, update: any) => {
        task.status = update.$set.status;
        task.outcome = update.$set.outcome;
        task.stages.ocr.status = update.$set["stages.ocr.status"];
        delete task.stages.ocr.error;
        return { modifiedCount: 1 };
      },
    },
    workflowTaskEvents: {
      find: () => ({ sort: () => ({ limit: () => ({ next: async () => events.at(-1) }) }) }),
      insertOne: async (event: any) => { events.push(event); },
    },
  };
  const service = new WorkflowTaskService(store);

  await (service as any).repairFalseMissingTerminalDegradations();

  assert.equal(task.status, "success");
  assert.equal(task.stages.ocr.status, "success");
  assert.equal(task.outcome.unresolvedStages, undefined);
  assert.equal(task.outcome.stageFinalization, undefined);
  assert.equal(events.at(-1)?.type, "task_status_repaired");
  assert.equal(events.at(-1)?.data.reason, "completed_stage_missing_terminal_event");
});
