import assert from "node:assert/strict";
import test from "node:test";
import { boundDocumentPreview } from "./document-preview";

test("boundDocumentPreview keeps short previews intact", () => {
  assert.deepEqual(boundDocumentPreview("short", 10), { text: "short", truncated: false });
});

test("boundDocumentPreview caps long previews and explains how to continue", () => {
  const result = boundDocumentPreview("abcdefghijk", 6);
  assert.equal(result.truncated, true);
  assert.match(result.text, /^abcdef/);
  assert.match(result.text, /打开原文件查看完整内容/);
});
