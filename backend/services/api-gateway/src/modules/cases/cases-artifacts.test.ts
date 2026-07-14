import { strict as assert } from "node:assert";
import { test } from "node:test";
import { extractCaseArtifactDescriptors } from "./cases.service";

function canvasMessage(files: Record<string, string>, fallbackDraft = ""): string {
  const encoded = Buffer.from(JSON.stringify(files), "utf8").toString("base64");
  return `reply\n\n__DRAFT_READY__\n__INTENT__:oa_drafting\n__VFS_FILES__:${encoded}\n\n${fallbackDraft}`;
}

test("does not archive empty OA placeholders or internal compliance notes", () => {
  const content = canvasMessage({
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { id: "oa_opinion", title: "意见陈述书", kind: "oa_opinion", content: "" },
        { id: "quality_memo", title: "一致性与形式合规自查", kind: "oa_compliance", content: "internal" },
      ],
    }),
    "draft.txt": "pipeline summary is not a completed artifact",
    "opinion_response.txt": "",
    "claims_amendment.txt": "",
  }, "legacy fallback must not override a structured artifact list");

  assert.deepEqual(extractCaseArtifactDescriptors(content), []);
});

test("archives only completed user-facing OA artifacts", () => {
  const content = canvasMessage({
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { id: "oa_opinion", title: "意见陈述书", kind: "oa_opinion", content: "正式答复正文" },
        { id: "quality_memo", title: "一致性与形式合规自查", kind: "oa_compliance", content: "internal" },
      ],
    }),
    "opinion_response.txt": "正式答复正文",
    "claims_amendment.txt": "",
  });

  assert.deepEqual(extractCaseArtifactDescriptors(content), [{
    artifactId: "oa_opinion",
    title: "意见陈述书",
    kind: "oa_opinion",
    canvasIntent: "oa_drafting",
  }]);
});

test("uses explicit OA canvas files instead of stale artifact content", () => {
  const content = canvasMessage({
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { id: "oa_opinion", title: "意见陈述书", kind: "oa_opinion", content: "stale pipeline text" },
      ],
    }),
    "opinion_response.txt": "",
  });

  assert.deepEqual(extractCaseArtifactDescriptors(content), []);
});

test("requires actual translated draft content before archiving a manifest document", () => {
  const manifest = JSON.stringify({
    documents: [
      { id: "empty", title: "空译文", draftPath: "translations/empty/draft.txt" },
      { id: "ready", title: "完整译文", draftPath: "translations/ready/draft.txt" },
    ],
  });
  const content = canvasMessage({
    "translation_manifest.json": manifest,
    "translations/empty/draft.txt": "",
    "translations/ready/draft.txt": "translated body",
  });

  assert.deepEqual(extractCaseArtifactDescriptors(content), [{
    artifactId: "ready",
    title: "完整译文",
    kind: "translation",
    canvasIntent: "translation",
  }]);
});

test("keeps a legacy message without a structured manifest when it contains a real fallback draft", () => {
  assert.deepEqual(extractCaseArtifactDescriptors(canvasMessage({}, "legacy draft")), [{
    artifactId: "primary",
    title: "OA 答复文书",
    kind: "oa_drafting",
    canvasIntent: "oa_drafting",
  }]);
});
