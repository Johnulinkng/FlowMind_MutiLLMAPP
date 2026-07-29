import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanTranslationText,
  normalizeLegacyTranslationCheckpoint,
  normalizeSpacing,
  normalizeTranslationSegmentText,
  prepareTranslationCheckpointForCanvas,
  splitByFences,
  stripWrapperCodeFence,
} from "./translation-text";

test("cleanTranslationText keeps a mermaid code block intact", () => {
  const mermaid = '```mermaid\ngraph LR\n    A["土地利用"] --> B["分类"]\n```';
  assert.equal(cleanTranslationText(mermaid), mermaid);
});

test("cleanTranslationText wraps bare mermaid paragraphs", () => {
  assert.equal(
    cleanTranslationText('mermaid\ngraph TD\n    A["pose angle"] --> B["result"]'),
    '```mermaid\ngraph TD\n    A["pose angle"] --> B["result"]\n```',
  );
  assert.equal(
    cleanTranslationText('graph TD\n    A["pose angle"] --> B["result"]'),
    '```mermaid\ngraph TD\n    A["pose angle"] --> B["result"]\n```',
  );
});

test("cleanTranslationText wraps bare mermaid inside a larger document", () => {
  const input = 'before\n\nmermaid\ngraph TD\n    A["pose angle"] --> B["result"]\n\nafter';
  const output = cleanTranslationText(input);
  assert.ok(output.includes('```mermaid\ngraph TD\n    A["pose angle"] --> B["result"]\n```'));
  assert.ok(output.startsWith("before"));
  assert.ok(output.endsWith("after"));
});

test("cleanTranslationText strips a markdown wrapper fence around the whole text", () => {
  const wrapped = "```markdown\n# 标题\n\n正文内容。\n```";
  assert.equal(cleanTranslationText(wrapped), "# 标题\n\n正文内容。");
});

test("cleanTranslationText strips a bare wrapper fence but not inner code blocks", () => {
  const wrapped = "```\n# 标题\n\n```mermaid\ngraph TD\nA --> B\n```\n\n结尾。\n```";
  const cleaned = cleanTranslationText(wrapped);
  assert.ok(cleaned.startsWith("# 标题"));
  assert.ok(cleaned.includes("```mermaid\ngraph TD\nA --> B\n```"));
  assert.ok(cleaned.endsWith("结尾。"));
});

test("cleanTranslationText leaves a paragraph that merely starts with a fence alone", () => {
  // Opening ```mermaid with closing fence NOT at the end — not a wrapper.
  const text = "```mermaid\ngraph LR\nA --> B\n```\n\n后续说明文字。";
  assert.equal(cleanTranslationText(text), text);
});

test("cleanTranslationText keeps text starting with numbers", () => {
  assert.equal(cleanTranslationText("2024 Annual Report"), "2024 Annual Report");
  assert.equal(cleanTranslationText("10 个实施例如下"), "10 个实施例如下");
});

test("cleanTranslationText strips echoed line numbers with separators", () => {
  assert.equal(cleanTranslationText("1: 第一行\n2: 第二行"), "第一行\n第二行");
  assert.equal(cleanTranslationText("1 | 第一行"), "第一行");
});

test("cleanTranslationText does not strip line numbers inside real code fences", () => {
  // Non-wrapper language: fence is kept and its interior stays untouched.
  const mermaid = "```mermaid\n1: label line\n```";
  assert.equal(cleanTranslationText(mermaid), mermaid);
  // Wrapper language fence is removed first, then plain-text cleanup applies.
  assert.equal(cleanTranslationText("```text\n1: raw line\n```"), "raw line");
});

test("cleanTranslationText removes leading markdown keyword", () => {
  assert.equal(cleanTranslationText("markdown # 标题"), "# 标题");
});

test("cleanTranslationText unwraps a single-backtick whole wrap", () => {
  assert.equal(cleanTranslationText("`术语`"), "术语");
});

test("normalizeSpacing collapses blank lines between list items outside fences", () => {
  const input = "- 第一项\n\n- 第二项";
  assert.equal(normalizeSpacing(input), "- 第一项\n- 第二项");
});

test("normalizeSpacing leaves fenced content untouched", () => {
  const input = "```mermaid\n- a\n\n- b\n```";
  assert.equal(normalizeSpacing(input), input);
});

test("splitByFences treats an unterminated fence as fenced (streaming-safe)", () => {
  const regions = splitByFences("前言\n```mermaid\ngraph LR");
  assert.equal(regions.length, 2);
  assert.equal(regions[0]!.fenced, false);
  assert.equal(regions[1]!.fenced, true);
});

test("stripWrapperCodeFence never strips non-wrapper languages", () => {
  const python = "```python\nprint('hi')\n```";
  assert.equal(stripWrapperCodeFence(python), python);
});

test("cleanTranslationText heals split words and fences", () => {
  assert.equal(cleanTranslationText("```markdow\nn\nbody\n```"), "```markdown\nbody\n```");
  assert.equal(cleanTranslationText("```mermai\nd\nbody\n```"), "```mermaid\nbody\n```");
  assert.equal(cleanTranslationText("<div alig\nn=\"center\">"), "<div align=\"center\">");
});

test("normalizeTranslationSegmentText removes legacy markdown markers from heading segments", () => {
  assert.equal(normalizeTranslationSegmentText("# National Intellectual Property Administration", "heading"), "National Intellectual Property Administration");
  assert.equal(normalizeTranslationSegmentText("### Compact subsection", "heading"), "Compact subsection");
  assert.equal(normalizeTranslationSegmentText("#not-a-heading", "heading"), "#not-a-heading");
  assert.equal(normalizeTranslationSegmentText("# Body text stays literal", "paragraph"), "# Body text stays literal");
});

test("normalizeLegacyTranslationCheckpoint cleans persisted OCR wrappers and merges list continuations", () => {
  const sourceSegments = [
    { id: "seg_0001", order: 0, type: "list_item" as const, source: "- Intelligent routing; when there exists", pageNumber: 1 },
    { id: "seg_0002", order: 1, type: "paragraph" as const, source: "a key gap, fall back to DeepScout.", pageNumber: 1 },
    { id: "seg_0003", order: 2, type: "paragraph" as const, source: "[VISION_PAGE:1]", pageNumber: 2 },
    { id: "seg_0004", order: 3, type: "heading" as const, source: "提取正文", pageNumber: 2 },
    { id: "seg_0005", order: 4, type: "list_item" as const, source: "- Retrieval optimization.", pageNumber: 2 },
  ];
  const draftSegments = {
    seg_0001: { id: "seg_0001", order: 0, target: "- 智能路由；当存在", batchId: "b1" },
    seg_0002: { id: "seg_0002", order: 1, target: "关键缺口时回退 DeepScout。", batchId: "b1" },
    seg_0003: { id: "seg_0003", order: 2, target: "[VISION_PAGE:1]", batchId: "b2" },
    seg_0004: { id: "seg_0004", order: 3, target: "Extract Body Text", batchId: "b2" },
    seg_0005: { id: "seg_0005", order: 4, target: "- 检索优化。", batchId: "b2" },
  };

  const normalized = normalizeLegacyTranslationCheckpoint(sourceSegments, draftSegments);
  assert.deepEqual(normalized.sourceSegments.map(segment => segment.id), ["seg_0001", "seg_0005"]);
  assert.equal(normalized.sourceSegments[0]?.source, "- Intelligent routing; when there exists a key gap, fall back to DeepScout.");
  assert.equal(normalized.draftSegments?.seg_0001.target, "- 智能路由；当存在 关键缺口时回退 DeepScout。");
  assert.equal(normalized.draftSegments?.seg_0003, undefined);
  assert.equal(normalized.draftSegments?.seg_0004, undefined);
  assert.equal(normalized.draftSegments?.seg_0005.order, 1);
});

test("normalizeLegacyTranslationCheckpoint restores outline heading metadata without changing ids or text", () => {
  const sourceSegments = [
    { id: "seg_0012", order: 0, type: "paragraph" as const, source: "二、薪酬待遇", pageNumber: 1 },
    { id: "seg_0013", order: 1, type: "paragraph" as const, source: "基本薪资:税前人民币 18,000 元/月。", pageNumber: 1 },
    { id: "seg_0020", order: 2, type: "paragraph" as const, source: "(二)归属计划", pageNumber: 3 },
  ];
  const draftSegments = {
    seg_0012: { id: "seg_0012", order: 0, target: "II. Compensation and Benefits", batchId: "b1" },
    seg_0013: { id: "seg_0013", order: 1, target: "Base salary: RMB 18,000 per month.", batchId: "b1" },
    seg_0020: { id: "seg_0020", order: 2, target: "(II) Vesting Schedule", batchId: "b2" },
  };

  const normalized = normalizeLegacyTranslationCheckpoint(sourceSegments, draftSegments);

  assert.deepEqual(
    normalized.sourceSegments.map(segment => ({ id: segment.id, type: segment.type, level: segment.headingLevel })),
    [
      { id: "seg_0012", type: "heading", level: 2 },
      { id: "seg_0013", type: "paragraph", level: undefined },
      { id: "seg_0020", type: "heading", level: 3 },
    ],
  );
  assert.equal(normalized.draftSegments?.seg_0012.target, "II. Compensation and Benefits");
  assert.equal(normalized.draftSegments?.seg_0020.target, "(II) Vesting Schedule");
});

test("normalizeLegacyTranslationCheckpoint joins saved visual wraps without losing source or target text", () => {
  const sourceSegments = [
    { id: "seg_0015", order: 0, type: "paragraph" as const, source: "薪资发放:每月固定日期以银行转账方式发放,具体日期以", pageNumber: 1 },
    { id: "seg_0016", order: 1, type: "paragraph" as const, source: "公司薪酬制度为准。依法缴纳的个人所得税由公司代扣代缴。", pageNumber: 2 },
    { id: "seg_0020", order: 2, type: "paragraph" as const, source: "(二)归属计划", pageNumber: 2 },
    { id: "seg_0021", order: 3, type: "paragraph" as const, source: "期权自您实际入职之日起，按以下计划逐年归属，归属须以您持续在职并", pageNumber: 2 },
    { id: "seg_0022", order: 4, type: "paragraph" as const, source: "达成当年团队业务目标为前提:", pageNumber: 2 },
  ];
  const draftSegments = {
    seg_0015: { id: "seg_0015", order: 0, target: "Salary payment is subject to the", batchId: "b1" },
    seg_0016: { id: "seg_0016", order: 1, target: "Company compensation policy. Tax is withheld.", batchId: "b1" },
    seg_0020: { id: "seg_0020", order: 2, target: "(II) Vesting Schedule", batchId: "b2" },
    seg_0021: { id: "seg_0021", order: 3, target: "Vesting is subject to continuous employment and", batchId: "b2" },
    seg_0022: { id: "seg_0022", order: 4, target: "achievement of annual team goals:", batchId: "b2" },
  };

  const normalized = normalizeLegacyTranslationCheckpoint(sourceSegments, draftSegments);

  assert.deepEqual(normalized.sourceSegments.map(segment => segment.id), ["seg_0015", "seg_0020", "seg_0021"]);
  assert.equal(
    normalized.sourceSegments[0]?.source,
    "薪资发放:每月固定日期以银行转账方式发放,具体日期以公司薪酬制度为准。依法缴纳的个人所得税由公司代扣代缴。",
  );
  assert.equal(normalized.sourceSegments[1]?.type, "heading");
  assert.equal(
    normalized.sourceSegments[2]?.source,
    "期权自您实际入职之日起，按以下计划逐年归属，归属须以您持续在职并达成当年团队业务目标为前提:",
  );
  assert.equal(
    normalized.draftSegments?.seg_0015.target,
    "Salary payment is subject to the Company compensation policy. Tax is withheld.",
  );
  assert.equal(
    normalized.draftSegments?.seg_0021.target,
    "Vesting is subject to continuous employment and achievement of annual team goals:",
  );
  assert.equal(normalized.draftSegments?.seg_0016, undefined);
  assert.equal(normalized.draftSegments?.seg_0022, undefined);
});

test("normalizeLegacyTranslationCheckpoint restores a swallowed numbered section title", () => {
  const sourceSegments = [
    { id: "seg_0001", order: 0, type: "list_item" as const, source: "- Intelligent routing; when there exists", pageNumber: 1 },
    { id: "seg_0002", order: 1, type: "paragraph" as const, source: "a key gap, revise the conclusion. 2. Tool integration and knowledge base construction", pageNumber: 1 },
    { id: "seg_0003", order: 2, type: "list_item" as const, source: "- Local knowledge base", pageNumber: 1 },
  ];
  const draftSegments = {
    seg_0001: { id: "seg_0001", order: 0, target: "- 智能路由；当存在", batchId: "b1" },
    seg_0002: { id: "seg_0002", order: 1, target: "关键缺口时修订结论。 2. 工具集成与知识库构建", batchId: "b1" },
    seg_0003: { id: "seg_0003", order: 2, target: "- 本地知识库", batchId: "b1" },
  };

  const normalized = normalizeLegacyTranslationCheckpoint(sourceSegments, draftSegments);
  assert.equal(normalized.sourceSegments.length, 3);
  assert.equal(normalized.sourceSegments[0]?.source, "- Intelligent routing; when there exists a key gap, revise the conclusion.");
  assert.equal(normalized.sourceSegments[1]?.type, "heading");
  assert.equal(normalized.sourceSegments[1]?.headingLevel, 2);
  assert.equal(normalized.sourceSegments[1]?.source, "2. Tool integration and knowledge base construction");
  assert.equal(normalized.draftSegments?.seg_0001.target, "- 智能路由；当存在 关键缺口时修订结论。");
  assert.equal(normalized.draftSegments?.seg_0002.target, "2. 工具集成与知识库构建");
});

test("prepareTranslationCheckpointForCanvas keeps layout-backed claim blocks one-to-one", () => {
  const sourceSegments = [
    {
      id: "seg_claim_18",
      order: 18,
      type: "list_item" as const,
      source: "18. A method ending without punctuation",
      pageNumber: 2,
      layoutBlockId: "page-2-block-18",
    },
    {
      id: "seg_claim_19",
      order: 19,
      type: "paragraph" as const,
      source: "19. An apparatus configured to perform the following:",
      pageNumber: 2,
      layoutBlockId: "page-2-block-19",
    },
  ];
  const draftSegments = {
    seg_claim_18: { target: "18. 一种方法" },
    seg_claim_19: { target: "19. 一种装置" },
  };

  const prepared = prepareTranslationCheckpointForCanvas(sourceSegments, draftSegments);

  assert.deepEqual(prepared.sourceSegments.map(segment => segment.id), [
    "seg_claim_18",
    "seg_claim_19",
  ]);
  assert.equal(prepared.draftSegments?.seg_claim_18.target, "18. 一种方法");
  assert.equal(prepared.draftSegments?.seg_claim_19.target, "19. 一种装置");
});
