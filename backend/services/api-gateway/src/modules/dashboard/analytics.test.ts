import assert = require("node:assert/strict");
import test = require("node:test");

import { buildAdminDashboard } from "./analytics";

test("dashboard excludes orchestrator envelope estimates from billable usage", () => {
  const now = new Date().toISOString();
  const dashboard = buildAdminDashboard({
    users: [
      {
        id: "user-1",
        displayName: "Test User",
        email: "test@example.com",
        role: "admin",
        orgId: "org-1",
        createdAt: now,
      } as any,
    ],
    models: [],
    days: 1,
    logs: [
      {
        id: "orchestrator-envelope",
        userId: "user-1",
        userLabel: "Test User",
        modelId: "agent-orchestrator",
        provider: "flowmind",
        promptTokens: 18,
        completionTokens: 1_910_136,
        totalTokens: 1_910_154,
        responseCost: 9.55076,
        durationMs: 1000,
        success: true,
        createdAt: now,
      },
      {
        id: "translation-provider",
        userId: "user-1",
        userLabel: "Test User",
        modelId: "deepseek-v4-flash",
        provider: "deepseek",
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        responseCost: 0.0123,
        durationMs: 900,
        success: true,
        createdAt: now,
      },
    ] as any,
  });

  assert.equal(dashboard.summary.requestCount, 2);
  assert.equal(dashboard.summary.totalTokens, 150);
  assert.equal(dashboard.summary.responseCost, 0.0123);
  assert.equal(dashboard.recent.find((item) => item.id === "orchestrator-envelope")?.totalTokens, 0);
  assert.equal(dashboard.recent.find((item) => item.id === "orchestrator-envelope")?.responseCost, 0);
});
