import assert from "node:assert/strict";
import test from "node:test";
import { reconcileSessionActivity } from "./session-activity";

test("live API activity clears stale database activity", () => {
  const sessions = reconcileSessionActivity([
    { id: "session_stale", isActive: true },
    { id: "session_live", isActive: false },
  ], ["session_live"]);

  assert.deepEqual(sessions, [
    { id: "session_stale", isActive: false },
    { id: "session_live", isActive: true },
  ]);
});

test("database activity remains a fallback when live state is unavailable", () => {
  const sessions = [{ id: "session_fallback", isActive: true }];
  assert.equal(reconcileSessionActivity(sessions, null), sessions);
});
