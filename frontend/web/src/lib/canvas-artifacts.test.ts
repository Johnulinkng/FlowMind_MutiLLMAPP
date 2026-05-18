import assert from "node:assert/strict";
import test from "node:test";
import {
  findLastUnboundDraftReadyMessageId,
  mapOaArtifactsToDualDocs,
  parseCanvasArtifacts,
  resolveOaDualDocsFromVfs,
  selectCanvasDraftFromVfs,
} from "./canvas-artifacts";

test("mapOaArtifactsToDualDocs maps dual docs by kind", () => {
  const parsed = parseCanvasArtifacts(JSON.stringify({
    intent: "oa_drafting",
    artifacts: [
      { title: "Doc 1", kind: "oa_opinion", content: "opinion body" },
      { title: "Doc 2", kind: "oa_claims", content: "claims body" },
    ],
  }));
  assert.ok(parsed);
  const mapped = mapOaArtifactsToDualDocs(parsed.artifacts);
  assert.equal(mapped.opinionResponse, "opinion body");
  assert.equal(mapped.claimsAmendment, "claims body");
});

test("parseCanvasArtifacts keeps progressive OA tabs without content", () => {
  const parsed = parseCanvasArtifacts(JSON.stringify({
    intent: "oa_drafting",
    artifacts: [
      {
        id: "oa_opinion",
        title: "意见陈述书",
        kind: "oa_opinion",
        content: "",
        status: "streaming",
        progressLabel: "正在起草意见陈述书...",
      },
    ],
  }));
  assert.ok(parsed);
  assert.equal(parsed.artifacts.length, 1);
  assert.equal(parsed.artifacts[0]?.status, "streaming");
  assert.equal(parsed.artifacts[0]?.progressLabel, "正在起草意见陈述书...");
});

test("resolveOaDualDocsFromVfs prioritizes explicit OA files", () => {
  const vfs = {
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { title: "意见陈述书", kind: "oa_opinion", content: "artifact opinion" },
        { title: "权利要求修改稿", kind: "oa_claims", content: "artifact claims" },
      ],
    }),
    "opinion_response.txt": "explicit opinion",
  };
  const docs = resolveOaDualDocsFromVfs(vfs);
  assert.equal(docs.opinionResponse, "explicit opinion");
  assert.equal(docs.claimsAmendment, "artifact claims");
});

test("selectCanvasDraftFromVfs avoids first-artifact fallback for OA", () => {
  const vfs = {
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { title: "修改说明", kind: "memo", content: "memo-only artifact" },
      ],
    }),
  };
  const draft = selectCanvasDraftFromVfs(vfs, "oa_drafting", "");
  assert.equal(draft, "");
});

test("selectCanvasDraftFromVfs does not fall back to draft.txt for OA", () => {
  const vfs = {
    "draft.txt": "legacy draft fallback",
  };
  const draft = selectCanvasDraftFromVfs(vfs, "oa_drafting", "fallback");
  assert.equal(draft, "");
});

test("selectCanvasDraftFromVfs still falls back to first artifact for non-OA", () => {
  const vfs = {
    "canvas_artifacts.json": JSON.stringify({
      intent: "document_drafting",
      artifacts: [
        { title: "分析备忘录", kind: "memo", content: "memo content" },
      ],
    }),
  };
  const draft = selectCanvasDraftFromVfs(vfs, "document_drafting", "");
  assert.equal(draft, "memo content");
});

test("findLastUnboundDraftReadyMessageId returns latest pending marker", () => {
  const markerId = findLastUnboundDraftReadyMessageId([
    { id: "m1", role: "assistant", text: "__DRAFT_READY__", canvasContent: { draft: "old" } },
    { id: "m2", role: "assistant", text: "normal reply" },
    { id: "m3", role: "assistant", text: "__DRAFT_READY__" },
  ]);
  assert.equal(markerId, "m3");
});

test("resolveOaDualDocsFromVfs honors explicit empty OA slot as clear signal", () => {
  const vfs = {
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { title: "意见陈述书", kind: "oa_opinion", content: "artifact opinion" },
      ],
    }),
    "opinion_response.txt": "",
  };
  const docs = resolveOaDualDocsFromVfs(vfs);
  assert.equal(docs.opinionResponse, "");
  assert.equal(docs.claimsAmendment, "");
});
