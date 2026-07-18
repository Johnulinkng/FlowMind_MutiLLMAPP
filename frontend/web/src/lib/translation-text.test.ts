import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanTranslationText,
  normalizeSpacing,
  normalizeTranslationSegmentText,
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
