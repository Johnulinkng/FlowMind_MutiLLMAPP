import assert from "node:assert/strict";
import test from "node:test";
import {
  extractOaComplianceArtifactFromVfs,
  findLastUnboundDraftReadyMessageId,
  buildTranslationDocumentVfs,
  getTranslationArtifactMetadata,
  getVisibleCanvasArtifacts,
  mapOaArtifactsToDualDocs,
  parseCanvasArtifacts,
  parseTranslationManifest,
  preferredTranslationCanvasIndex,
  resolveOaDualDocsFromVfs,
  selectCanvasDraftFromVfs,
  summarizeOaComplianceArtifact,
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

test("parseTranslationManifest maps named translation documents", () => {
  const manifest = parseTranslationManifest(JSON.stringify({
    version: 1,
    intent: "translation",
    documents: [
      {
        id: "doc_a",
        title: "alpha.pdf",
        sourcePath: "translations/doc_a/source.txt",
        draftPath: "translations/doc_a/draft.txt",
        draftSegmentsPath: "translations/doc_a/draft_segments.json",
      },
    ],
  }));
  assert.ok(manifest);
  assert.equal(manifest.documents[0]?.title, "alpha.pdf");
  const vfs = buildTranslationDocumentVfs({
    "translations/doc_a/source.txt": "source",
    "translations/doc_a/draft.txt": "draft",
    "translations/doc_a/draft_segments.json": "{}",
  }, manifest.documents[0]!);
  assert.equal(vfs["source.txt"], "source");
  assert.equal(vfs["draft.txt"], "draft");
  assert.equal(vfs["translation_active_doc.json"]?.includes("alpha.pdf"), true);
});

test("preferredTranslationCanvasIndex opens the requested product instead of the first product", () => {
  const canvases = [
    { translationDocId: "older_translation" },
    { translationDocId: "latest_translation" },
  ];
  assert.equal(preferredTranslationCanvasIndex(canvases, "latest_translation"), 1);
  assert.equal(preferredTranslationCanvasIndex(canvases, "missing_translation"), 0);
});

test("translation artifact metadata uses the OCR-grounded display title", () => {
  const metadata = getTranslationArtifactMetadata({
    "translation_report.json": JSON.stringify({
      title: "华东渠道季度复盘",
      summary: "覆盖渠道表现、预算差异与后续安排。",
      documents: [{ id: "scan", title: "scan_001.pdf", displayTitle: "华东渠道季度复盘" }],
    }),
    "segments.json": JSON.stringify([{ type: "heading", source: "季度渠道复盘" }]),
  }, "scan");

  assert.deepEqual(metadata, {
    title: "华东渠道季度复盘",
    summary: "覆盖渠道表现、预算差异与后续安排。",
  });
});

test("legacy translation metadata derives its title from structured content", () => {
  const metadata = getTranslationArtifactMetadata({
    "segments.json": JSON.stringify([{ type: "heading", source: "季度渠道复盘" }]),
    "draft.txt": "Quarterly channel review",
  });

  assert.equal(metadata.title, "季度渠道复盘");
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

test("getVisibleCanvasArtifacts hides OA compliance memo from visible tabs", () => {
  const parsed = parseCanvasArtifacts(JSON.stringify({
    intent: "oa_drafting",
    artifacts: [
      { id: "oa_opinion", title: "Opinion", kind: "oa_opinion", content: "opinion body" },
      { id: "strategy_memo", title: "一致性与形式合规自查", kind: "strategy_memo", content: "memo body" },
    ],
  }));
  assert.ok(parsed);
  const visible = getVisibleCanvasArtifacts(parsed.artifacts, parsed.intent);
  assert.equal(visible.length, 1);
  assert.equal(visible[0]?.id, "oa_opinion");
});

test("getVisibleCanvasArtifacts hides blank OA claims placeholder", () => {
  const parsed = parseCanvasArtifacts(JSON.stringify({
    intent: "oa_drafting",
    artifacts: [
      { id: "oa_opinion", title: "Opinion", kind: "oa_opinion", content: "opinion body" },
      { id: "oa_claims", title: "Claims Amendment", kind: "oa_claims", content: "", status: "streaming" },
      { id: "oa_claims_ready", title: "Claims Amendment Ready", kind: "oa_claims", content: "claims body" },
    ],
  }));
  assert.ok(parsed);
  const visible = getVisibleCanvasArtifacts(parsed.artifacts, parsed.intent);
  assert.deepEqual(visible.map((artifact) => artifact.id), ["oa_opinion", "oa_claims_ready"]);
});

test("getVisibleCanvasArtifacts keeps strategy-like memo for non-OA canvases", () => {
  const parsed = parseCanvasArtifacts(JSON.stringify({
    intent: "document_drafting",
    artifacts: [
      { id: "strategy_memo", title: "Strategy memo", kind: "strategy_memo", content: "memo body" },
    ],
  }));
  assert.ok(parsed);
  const visible = getVisibleCanvasArtifacts(parsed.artifacts, parsed.intent);
  assert.equal(visible.length, 1);
  assert.equal(visible[0]?.id, "strategy_memo");
});

test("extractOaComplianceArtifactFromVfs returns hidden OA memo for logs", () => {
  const artifact = extractOaComplianceArtifactFromVfs({
    "canvas_artifacts.json": JSON.stringify({
      intent: "oa_drafting",
      artifacts: [
        { id: "oa_opinion", title: "Opinion", kind: "oa_opinion", content: "opinion body" },
        {
          id: "strategy_memo",
          title: "一致性与形式合规自查",
          kind: "strategy_memo",
          content: "## 一致性与形式合规自查\n\n- [x] 已核对编号\n- [x] 已核对提交文件",
        },
      ],
    }),
  }, "oa_drafting");
  assert.ok(artifact);
  assert.equal(artifact.id, "strategy_memo");
  assert.equal(summarizeOaComplianceArtifact(artifact, 20).includes("已核对编号"), true);
});

test("summarizeOaComplianceArtifact hides internal pipeline terms from old OA memos", () => {
  const summary = summarizeOaComplianceArtifact({
    id: "strategy_memo",
    title: "一致性与形式合规自查",
    kind: "strategy_memo",
    content: [
      "## 一致性与形式合规自查",
      "1. orchestrator 已收到附件/文本上下文并传入 draft_oa_reply。",
      "2. draft_oa_reply 已收到完整策略 option 结构。",
      "3. Stage 0 已在 Stage 1-3 之前完成法律推理提取。",
      "4. geminiFileRefs 链路已贯通。",
    ].join("\n"),
  });
  assert.equal(summary.includes("draft_oa_reply"), false);
  assert.equal(summary.includes("orchestrator"), false);
  assert.equal(summary.includes("原文证据核对"), true);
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
