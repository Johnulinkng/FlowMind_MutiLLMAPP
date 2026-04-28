import assert from "node:assert/strict";
import test from "node:test";
import { parsePageBreakAnnotatedText, stripPageBreakMarkers } from "./page-breaks";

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

test("parsePageBreakAnnotatedText splits inline marker and trailing text", () => {
  const input = "<§§FM_PAGE:12§§> 根据提供的文档内容，以下是该页面的详细数据提取：";
  const parsed = parsePageBreakAnnotatedText(input);
  assert.deepEqual(parsed.breaks.map((b) => b.pageNumber), [12]);
  assert.deepEqual(parsed.paragraphs, ["根据提供的文档内容，以下是该页面的详细数据提取："]);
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

test("stripPageBreakMarkers removes new and legacy markers while keeping content", () => {
  const input = "<§§FM_PAGE:8§§> alpha\n----- FLOWMIND_PAGE_BREAK ----- [Page 9]\nbeta";
  assert.equal(stripPageBreakMarkers(input), "alpha\n\nbeta");
});
