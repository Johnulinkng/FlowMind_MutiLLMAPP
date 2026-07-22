import { strict as assert } from "node:assert";
import { test } from "node:test";
import { deriveCaseWorkbenchKinds, extractCaseArtifactDescriptors } from "./cases.service";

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
    title: "translated body",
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

test("indexes the model-written translation summary separately from the title", () => {
  const content = canvasMessage({
    "draft.txt": "translated body",
    "translation_report.json": JSON.stringify({
      title: "赵亮简历",
      summary: "候选人具备多智能体研发与评审系统经验，建议重点核对项目指标。",
      documents: [{ title: "赵亮简历" }],
    }),
  });
  const translationContent = content.replace("__INTENT__:oa_drafting", "__INTENT__:translation");

  assert.deepEqual(extractCaseArtifactDescriptors(translationContent), [{
    artifactId: "primary",
    title: "赵亮简历",
    summary: "候选人具备多智能体研发与评审系统经验，建议重点核对项目指标。",
    kind: "translation",
    canvasIntent: "translation",
  }]);
});

test("prefers the OCR-grounded display title over the upload filename", () => {
  const content = canvasMessage({
    "draft.txt": "translated body",
    "segments.json": JSON.stringify([{ id: "seg_1", type: "heading", source: "季度渠道复盘" }]),
    "translation_report.json": JSON.stringify({
      title: "华东渠道季度复盘",
      summary: "复盘覆盖渠道表现、预算差异与下一步安排。",
      documents: [{ id: "scan", title: "scan_001.pdf", displayTitle: "华东渠道季度复盘" }],
    }),
  }).replace("__INTENT__:oa_drafting", "__INTENT__:translation");

  assert.deepEqual(extractCaseArtifactDescriptors(content), [{
    artifactId: "primary",
    title: "华东渠道季度复盘",
    summary: "复盘覆盖渠道表现、预算差异与下一步安排。",
    kind: "translation",
    canvasIntent: "translation",
  }]);
});

test("derives a legacy translation title from structured content instead of a fixed label", () => {
  const content = canvasMessage({
    "draft.txt": "Quarterly channel review\n\nTranslated body",
    "segments.json": JSON.stringify([{ id: "seg_1", type: "heading", source: "季度渠道复盘" }]),
  }).replace("__INTENT__:oa_drafting", "__INTENT__:translation");

  assert.equal(extractCaseArtifactDescriptors(content)[0]?.title, "季度渠道复盘");
});

test("derives workbench filters from structured workflow and artifact metadata", () => {
  assert.deepEqual(deriveCaseWorkbenchKinds(
    { workflowStatus: "oa_pending" },
    [{ kind: "translation", canvasIntent: "translation" }],
  ), ["oa", "translation"]);
  assert.deepEqual(deriveCaseWorkbenchKinds(
    { workflowStatus: "translation_review" },
    [],
  ), ["translation"]);
  assert.deepEqual(deriveCaseWorkbenchKinds(
    { patentNo: "WO202600001" },
    [],
  ), ["oa"]);
});
