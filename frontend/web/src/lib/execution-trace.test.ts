import * as assert from "node:assert/strict";
import { test } from "node:test";

import { shouldShowDetailedTrace } from "./execution-trace";

test("hides routine orchestration stages for ordinary chat", () => {
  assert.equal(shouldShowDetailedTrace({
    stages: ["intent_classifying", "business_processing", "reply_generation"],
    toolCount: 0,
    taskStatus: "success",
  }), false);
});

test("keeps the detailed trace for document work, tools, and attention states", () => {
  assert.equal(shouldShowDetailedTrace({ stages: ["file_parsing"], toolCount: 0 }), true);
  assert.equal(shouldShowDetailedTrace({ stages: ["reply_generation"], toolCount: 1 }), true);
  assert.equal(shouldShowDetailedTrace({ stages: ["reply_generation"], toolCount: 0, taskStatus: "degraded" }), true);
});
