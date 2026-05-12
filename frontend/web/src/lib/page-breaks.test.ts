import assert from "node:assert/strict";
import test from "node:test";
import {
  derivePageBreaksFromSegments,
  formatPageBreakLabel,
  parsePageBreakAnnotatedText,
  stripPageBreakMarkers,
} from "./page-breaks";

test("parsePageBreakAnnotatedText parses new marker format", () => {
  const input = [
    "<§§FM_PAGE:1§§>",
    "first paragraph",
    "",
    "<§§FM_PAGE:2§§>",
    "second paragraph",
  ].join("\n");
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.paragraphs, ["first paragraph", "second paragraph"]);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [1, 2]);
});

test("parsePageBreakAnnotatedText keeps legacy marker compatibility", () => {
  const input = [
    "----- FLOWMIND_PAGE_BREAK ----- [Page 3]",
    "legacy paragraph",
  ].join("\n");
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.paragraphs, ["legacy paragraph"]);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [3]);
});

test("parsePageBreakAnnotatedText handles legacy marker without page number", () => {
  const input = [
    "----- FLOWMIND_PAGE_BREAK -----",
    "legacy paragraph",
  ].join("\n");
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.paragraphs, ["legacy paragraph"]);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [null]);
});

test("parsePageBreakAnnotatedText splits inline marker and trailing text", () => {
  const input = "<§§FM_PAGE:12§§> 根据提供的文档内容，以下是该页面的详细数据提取：";
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [12]);
  assert.deepEqual(parsed.paragraphs, ["根据提供的文档内容，以下是该页面的详细数据提取："]);
});

test("parsePageBreakAnnotatedText handles marker followed by immediate text", () => {
  const input = "<§§FM_PAGE:5§§>第一段正文内容";
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [5]);
  assert.deepEqual(parsed.paragraphs, ["第一段正文内容"]);
});

test("parsePageBreakAnnotatedText handles consecutive new markers", () => {
  const input = "<§§FM_PAGE:1§§>\n<§§FM_PAGE:2§§>\n正文";
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [1, 2]);
  assert.deepEqual(parsed.paragraphs, ["正文"]);
});

test("parsePageBreakAnnotatedText deduplicates consecutive identical page numbers", () => {
  const input = [
    "<§§FM_PAGE:1§§>",
    "段落 A",
    "",
    "<§§FM_PAGE:1§§>",
    "段落 B",
    "",
    "<§§FM_PAGE:1§§>",
    "段落 C",
  ].join("\n");
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => ({ index: b.index, pageNumber: b.pageNumber })), [{ index: 0, pageNumber: 1 }]);
  assert.deepEqual(parsed.paragraphs, ["段落 A", "段落 B", "段落 C"]);
});

test("parsePageBreakAnnotatedText handles mixed markers and blank lines", () => {
  const input = [
    "<§§FM_PAGE:1§§> first",
    "",
    "second",
    "",
    "----- FLOWMIND_PAGE_BREAK ----- [Page 2] third",
    "",
    "<§§FM_PAGE:3§§>",
    "fourth",
  ].join("\n");
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [1, 2, 3]);
  assert.deepEqual(parsed.paragraphs, ["first", "second", "third", "fourth"]);
});

test("derivePageBreaksFromSegments supports chinese labels for segmented mode", () => {
    const breaks = derivePageBreaksFromSegments([
        { pageNumber: 1 },
        { pageNumber: null },
        { pageNumber: 2 },
        {},
    ]);
    assert.deepEqual(breaks.map((b) => b.pageNumber), [1, 2]);
    assert.equal(formatPageBreakLabel(1), "第 1 页");
    assert.equal(formatPageBreakLabel(2), "第 2 页");
    assert.equal(formatPageBreakLabel(null), "分页");
});

test("derivePageBreaksFromSegments deduplicates consecutive identical page numbers", () => {
    const breaks = derivePageBreaksFromSegments([
        { pageNumber: 1 },
        { pageNumber: 1 },
        { pageNumber: 1 },
        { pageNumber: 2 },
        { pageNumber: 2 },
        { pageNumber: 3 },
        { pageNumber: null },
        { pageNumber: 3 },
    ]);
    assert.deepEqual(
        breaks.map((b) => ({ index: b.index, pageNumber: b.pageNumber })),
        [
            { index: 0, pageNumber: 1 },
            { index: 3, pageNumber: 2 },
            { index: 5, pageNumber: 3 },
        ],
    );
});

test("stripPageBreakMarkers removes new and legacy markers while keeping content", () => {
  const input = "<§§FM_PAGE:8§§> alpha\n----- FLOWMIND_PAGE_BREAK ----- [Page 9]\nbeta";
  assert.equal(stripPageBreakMarkers(input), "alpha\n\nbeta");
});
