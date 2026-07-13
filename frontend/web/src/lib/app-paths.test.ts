import assert from "node:assert/strict";
import test from "node:test";

import { normalizeNextRouterPath, withAppBasePath } from "./app-paths";

test("normalizeNextRouterPath removes one or more workbench base paths", () => {
  assert.equal(normalizeNextRouterPath("/workbench"), "/");
  assert.equal(normalizeNextRouterPath("/workbench/cases?status=active"), "/cases?status=active");
  assert.equal(normalizeNextRouterPath("/workbench/workbench"), "/");
  assert.equal(normalizeNextRouterPath("/workbench/workbench?from=login"), "/?from=login");
});

test("normalizeNextRouterPath rejects external-looking paths", () => {
  assert.equal(normalizeNextRouterPath("//example.com"), "/");
  assert.equal(normalizeNextRouterPath("/\\example.com"), "/");
  assert.equal(normalizeNextRouterPath("https://example.com"), "/");
});

test("withAppBasePath creates browser locations without duplicating the base path", () => {
  assert.equal(withAppBasePath("/login"), "/workbench/login");
  assert.equal(withAppBasePath("/workbench/login"), "/workbench/login");
  assert.equal(withAppBasePath("/workbench/workbench/login"), "/workbench/login");
});
