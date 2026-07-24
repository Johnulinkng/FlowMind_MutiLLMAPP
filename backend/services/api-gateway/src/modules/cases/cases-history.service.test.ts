import * as assert from "node:assert/strict";
import { test } from "node:test";

import {
  CasesService,
  compactCanvasMessageForHistory,
  compactCanvasPayloadFilesForTransport,
} from "./cases.service";

test("history compaction keeps the reply and Canvas reference but drops the duplicate draft", () => {
  const compacted = compactCanvasMessageForHistory(
    [
      "Translation completed.",
      "",
      "__DRAFT_READY__",
      "__DOC_ID__:doc_1",
      "__INTENT__:translation",
      "__VFS_REF__:canvas_message_1",
      "",
      "very long translated body",
    ].join("\n"),
    "canvas_message_1",
  );

  assert.equal(compacted, [
    "Translation completed.",
    "",
    "__DRAFT_READY__",
    "__DOC_ID__:doc_1",
    "__INTENT__:translation",
    "__VFS_REF__:canvas_message_1",
  ].join("\n"));
  assert.equal(compacted.includes("very long translated body"), false);
});

test("Canvas transport omits redundant full text when structured segments exist", () => {
  const files = compactCanvasPayloadFilesForTransport({
    "translation_manifest.json": JSON.stringify({
      documents: [{
        sourcePath: "translations/doc_1/source.txt",
        draftPath: "translations/doc_1/draft.txt",
        segmentsPath: "translations/doc_1/segments.json",
        draftSegmentsPath: "translations/doc_1/draft_segments.json",
      }],
    }),
    "translations/doc_1/source.txt": "source body",
    "translations/doc_1/draft.txt": "draft body",
    "translations/doc_1/segments.json": JSON.stringify([{ id: "seg_1", order: 0, source: "source body" }]),
    "translations/doc_1/draft_segments.json": JSON.stringify({ seg_1: { target: "draft body" } }),
    "translation_report.json": "{}",
  });

  assert.equal(files["translations/doc_1/source.txt"], undefined);
  assert.equal(files["translations/doc_1/draft.txt"], undefined);
  assert.ok(files["translations/doc_1/segments.json"]);
  assert.ok(files["translations/doc_1/draft_segments.json"]);
});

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

test("history read lazily compacts an already detached legacy Canvas message", async () => {
  const message: any = {
    id: "assistant_legacy",
    sessionId: "session_1",
    role: "assistant",
    content: [
      "Completed.",
      "",
      "__DRAFT_READY__",
      "__INTENT__:translation",
      "__VFS_REF__:canvas_assistant_legacy",
      "",
      "duplicate full translation",
    ].join("\n"),
    createdAt: "2026-07-18T10:01:00.000Z",
  };
  let persistedContent = "";
  const store: any = {
    messages: {
      find: () => ({
        sort: () => ({ toArray: async () => [message] }),
      }),
      updateOne: async (
        filter: Record<string, unknown>,
        update: { $set: { content: string; "metadata.canvasPayloadId": string } },
      ) => {
        assert.deepEqual(filter, { id: "assistant_legacy", sessionId: "session_1" });
        persistedContent = update.$set.content;
      },
    },
  };

  const result = await new CasesService(store).getMessages("session_1");

  assert.equal(result[0]?.content.includes("duplicate full translation"), false);
  assert.equal(persistedContent, result[0]?.content);
  assert.equal(result[0]?.metadata?.canvasPayloadId, "canvas_assistant_legacy");
});
