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
  assert.deepEqual(alternatives[1]!["stages.file_parsing.status"].$nin, ["success", "degraded", "failed", "review_required"]);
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
