import assert from "node:assert/strict";
import test from "node:test";

import { isCompleteWorkbenchSessionUser } from "./session-profile";

test("accepts a fully resolved authenticated profile", () => {
  assert.equal(isCompleteWorkbenchSessionUser({
    id: "user_1",
    displayName: "Attorney",
    role: "user",
    orgId: "org_1",
  }), true);
});

test("rejects partial profiles that would render the default User shell", () => {
  assert.equal(isCompleteWorkbenchSessionUser({ role: "user" }), false);
  assert.equal(isCompleteWorkbenchSessionUser({
    id: "user_1",
    displayName: "",
    role: "user",
    orgId: "org_1",
  }), false);
});
