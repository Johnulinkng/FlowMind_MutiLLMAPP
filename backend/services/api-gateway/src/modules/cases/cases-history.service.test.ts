import * as assert from "node:assert/strict";
import { test } from "node:test";

import { CasesService } from "./cases.service";

test("conversation history retains assistant replies and Canvas payloads from earlier workflow threads", async () => {
  const messages = [
    { id: "user_1", sessionId: "session_1", role: "user", content: "翻译这份文件", createdAt: "2026-07-18T10:00:00.000Z" },
    { id: "assistant_1", sessionId: "session_1", threadId: "thread_1", role: "assistant", content: "__DRAFT_READY__\n旧 Canvas", createdAt: "2026-07-18T10:01:00.000Z" },
    { id: "user_2", sessionId: "session_1", role: "user", content: "你好", createdAt: "2026-07-18T10:02:00.000Z" },
    { id: "assistant_2", sessionId: "session_1", threadId: "thread_2", role: "assistant", content: "你好！", createdAt: "2026-07-18T10:03:00.000Z" },
  ];
  const store: any = {
    messages: {
      find: (query: Record<string, unknown>) => {
        assert.deepEqual(query, { sessionId: "session_1" });
        return {
          sort: (sort: Record<string, number>) => {
            assert.deepEqual(sort, { createdAt: 1 });
            return { toArray: async () => messages };
          },
        };
      },
    },
  };

  const result = await new CasesService(store).getMessages("session_1");

  assert.deepEqual(result.map((message) => message.id), ["user_1", "assistant_1", "user_2", "assistant_2"]);
  assert.ok(result.some((message) => message.content.includes("__DRAFT_READY__")));
});
