import assert = require("node:assert/strict");
import test = require("node:test");
import type { TranslationLayoutBlock } from "@flowmind/contracts";
import { mergeLogicalLayoutTextBlocks, normalizeLayoutBlock } from "./gemini-file";

test("layout normalization keeps translatable header and footer text live", () => {
    const header = normalizeLayoutBlock({
        kind: "header",
        text: "国家知识产权局",
        box2d: [20, 240, 80, 760],
        rotation: 0,
        readingOrder: 0,
        translate: true,
    }, "page-2", 0)!;
    const pageNumber = normalizeLayoutBlock({
        kind: "footer",
        text: "2",
        box2d: [930, 480, 970, 520],
        rotation: 0,
        readingOrder: 1,
        translate: false,
    }, "page-2", 1)!;

    assert.equal(header.translate, true);
    assert.equal(pageNumber.translate, false);
});

test("layout normalization preserves table cell coordinates and spans", () => {
    const cell = normalizeLayoutBlock({
        kind: "table",
        text: "文件名称",
        box2d: [300, 180, 360, 760],
        rotation: 0,
        readingOrder: 4,
        translate: true,
        tableCell: {
            tableId: "prior-art",
            rowIndex: 0,
            columnIndex: 1,
            rowSpan: 2,
            columnSpan: 1,
        },
    }, "page-1", 4)!;

    assert.deepEqual(cell.tableCell, {
        tableId: "prior-art",
        rowIndex: 0,
        columnIndex: 1,
        rowSpan: 2,
        columnSpan: 1,
    });
    assert.equal(cell.translate, true);
});

test("layout normalization keeps indented claim clauses in one editable block", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "claim-1", kind: "list", text: "1. A method comprising:", box2d: [110, 121, 123, 448], rotation: 0, readingOrder: 0, translate: true, style: {} },
        { id: "claim-1-a", kind: "list", text: "opening a first connection;", box2d: [134, 184, 149, 594], rotation: 0, readingOrder: 1, translate: true, style: {} },
        { id: "claim-1-b", kind: "list", text: "opening a second connection;", box2d: [160, 184, 175, 594], rotation: 0, readingOrder: 2, translate: true, style: {} },
        { id: "claim-2", kind: "list", text: "2. The method of claim 1.", box2d: [190, 121, 210, 700], rotation: 0, readingOrder: 3, translate: true, style: {} },
    ];

    const merged = mergeLogicalLayoutTextBlocks([...blocks]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]?.id, "claim-1");
    assert.equal(merged[0]?.text, "1. A method comprising:\nopening a first connection;\nopening a second connection;");
    assert.deepEqual(merged[0]?.box2d, [110, 121, 175, 594]);
    assert.equal(merged[1]?.id, "claim-2");
});

test("layout normalization keeps a numbered patent paragraph together until the next marker", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "p110", kind: "paragraph", text: "[0110] When current flows through the battery cell,", box2d: [100, 50, 120, 900], rotation: 0, readingOrder: 0, translate: true, style: {} },
        { id: "p110-line-2", kind: "paragraph", text: "the voltage is set accordingly and remains constant.", box2d: [126, 50, 146, 900], rotation: 0, readingOrder: 1, translate: true, style: {} },
        { id: "p111", kind: "paragraph", text: "[0111] The voltage applies to a single cell.", box2d: [155, 50, 175, 900], rotation: 0, readingOrder: 2, translate: true, style: {} },
    ];

    const merged = mergeLogicalLayoutTextBlocks([...blocks]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]?.text, "[0110] When current flows through the battery cell,\nthe voltage is set accordingly and remains constant.");
    assert.equal(merged[1]?.id, "p111");
});
