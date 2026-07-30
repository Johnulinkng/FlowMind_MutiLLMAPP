import assert = require("node:assert/strict");
import test = require("node:test");
import { normalizeLayoutBlock } from "./gemini-file";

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
