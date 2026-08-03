import assert from "node:assert/strict";
import test from "node:test";
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import { buildInteractiveTranslationLayout } from "./translation-layout-model";

const layout: TranslationLayoutDocument = {
  version: 1,
  docId: "doc-layout",
  source: "gemini_layout",
  pages: [
    {
      pageNumber: 2,
      width: 1000,
      height: 1000,
      blocks: [],
    },
    {
      pageNumber: 1,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "later",
          kind: "paragraph",
          text: "second source block",
          box2d: [420, 160, 520, 860],
          rotation: 0,
          readingOrder: 3,
          translate: true,
          segmentId: "seg_0002",
        },
        {
          id: "figure",
          kind: "figure",
          text: "",
          box2d: [200, 100, 400, 900],
          rotation: 0,
          readingOrder: 1,
          translate: false,
        },
        {
          id: "figure-label",
          kind: "figure_text",
          text: "prior art",
          box2d: [350, 380, 390, 620],
          rotation: 0,
          readingOrder: 2,
          translate: true,
          segmentId: "seg_figure",
        },
        {
          id: "first",
          kind: "heading",
          text: "first source block",
          box2d: [80, 60, 150, 940],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_0001",
        },
      ],
    },
  ],
};

test("interactive translation layout keeps stable segment mapping and page order", () => {
  const pages = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
    seg_figure: 1,
    seg_0002: 2,
  });

  assert.deepEqual(pages.map((page) => page.pageNumber), [1, 2]);
  assert.deepEqual(
    pages[0]?.sourceBlocks.map((entry) => [entry.block.id, entry.segmentIndex]),
    [["first", 0], ["figure", 1], ["figure-label", 1], ["later", 2]],
  );
  assert.deepEqual(
    pages[0]?.targetItems.map((entry) => [entry.type, entry.block.id]),
    [["text", "first"], ["media", "figure"], ["text", "later"]],
  );
});

test("two-column patent pages use geometry when OCR sends section titles after the last paragraph", () => {
  const blocks: TranslationLayoutDocument["pages"][number]["blocks"] = [
    { id: "right-1", kind: "paragraph", text: "[0010] Right one", box2d: [80, 530, 150, 920], rotation: 0, readingOrder: 0, translate: true, segmentId: "seg_right_1" },
    { id: "right-2", kind: "paragraph", text: "[0011] Right two", box2d: [180, 530, 250, 920], rotation: 0, readingOrder: 1, translate: true, segmentId: "seg_right_2" },
    { id: "right-3", kind: "paragraph", text: "[0012] Right three", box2d: [280, 530, 350, 920], rotation: 0, readingOrder: 2, translate: true, segmentId: "seg_right_3" },
    { id: "left-1", kind: "paragraph", text: "[0001] Left one", box2d: [250, 80, 320, 470], rotation: 0, readingOrder: 3, translate: true, segmentId: "seg_left_1" },
    { id: "left-2", kind: "paragraph", text: "[0002] Left two", box2d: [350, 80, 420, 470], rotation: 0, readingOrder: 4, translate: true, segmentId: "seg_left_2" },
    { id: "summary", kind: "heading", text: "SUMMARY OF THE INVENTION", box2d: [480, 120, 535, 430], rotation: 0, readingOrder: 16, translate: true, segmentId: "seg_summary" },
    { id: "document-title", kind: "title", text: "INFORMATION PROCESSING APPARATUS", box2d: [35, 95, 110, 455], rotation: 0, readingOrder: 17, translate: true, segmentId: "seg_title", style: { bold: true, fontScale: "xl", align: "center" } },
    { id: "background", kind: "heading", text: "BACKGROUND OF THE INVENTION", box2d: [145, 125, 200, 425], rotation: 0, readingOrder: 18, translate: true, segmentId: "seg_background" },
  ];
  const twoColumnLayout: TranslationLayoutDocument = {
    version: 1,
    docId: "doc-two-column",
    source: "gemini_layout",
    pages: [{ pageNumber: 15, width: 1000, height: 1000, blocks }],
  };
  const segmentIndexById = Object.fromEntries(
    blocks.map((block, index) => [block.segmentId!, index]),
  );

  const page = buildInteractiveTranslationLayout(twoColumnLayout, segmentIndexById)[0]!;

  assert.equal(page.bodyColumnCount, 2);
  assert.deepEqual(
    page.targetColumns[0]?.map(item => item.block.id),
    ["document-title", "background", "left-1", "left-2", "summary"],
  );
  assert.deepEqual(
    page.targetColumns[1]?.map(item => item.block.id),
    ["right-1", "right-2", "right-3"],
  );
  assert.equal(page.targetColumns[0]?.[0]?.widthPercent, 100);
});

test("media blocks remain in reading order and own their editable figure text", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
    seg_figure: 1,
    seg_0002: 2,
  })[0]!;
  const media = page.targetItems[1]!;

  assert.equal(media.type, "media");
  if (media.type !== "media") return;
  assert.equal(media.imageMode, "block");
  assert.deepEqual(
    media.relatedBlocks.map(({ block, segmentIndex }) => [block.id, segmentIndex]),
    [["figure-label", 1]],
  );
  assert.deepEqual(media.cropBox2d, [156, 0, 414, 1000]);
  assert.ok((media.relatedBlocks[0]?.topPercent || 0) > 0);
});

test("interactive translation layout uses flowing widths and bounded gaps", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
    seg_figure: 1,
    seg_0002: 2,
  })[0]!;
  const first = page.targetItems[0]!;
  const later = page.targetItems[2]!;

  assert.equal(first.leftPercent, 6);
  assert.equal(first.widthPercent, 88);
  assert.equal(first.gapPercent, 8);
  assert.equal(later.gapPercent, 0.6);
  assert.equal("heightPercent" in first, false);
});

test("prose blocks use a bounded document body margin and still use available width", () => {
  const narrowLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 1,
      width: 1000,
      height: 1000,
      blocks: [{
        id: "narrow-paragraph",
        kind: "paragraph",
        text: "long source paragraph",
        box2d: [200, 360, 500, 640],
        rotation: 0,
        readingOrder: 0,
        translate: true,
        segmentId: "seg_narrow",
      }],
    }],
  };

  const item = buildInteractiveTranslationLayout(narrowLayout, {
    seg_narrow: 0,
  })[0]!.targetItems[0]!;

  assert.equal(item.leftPercent, 16);
  assert.equal(item.widthPercent, 80);
});

test("paragraph continuations keep the same left edge across source page breaks", () => {
  const continuationLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [
      {
        pageNumber: 9,
        width: 1000,
        height: 1000,
        blocks: [{
          id: "paragraph-page-9",
          kind: "paragraph",
          text: "first half",
          box2d: [700, 80, 880, 920],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_page_9",
        }],
      },
      {
        pageNumber: 10,
        width: 1000,
        height: 1000,
        blocks: [{
          id: "paragraph-page-10",
          kind: "paragraph",
          text: "continuation",
          box2d: [160, 260, 700, 920],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_page_10",
        }],
      },
    ],
  };

  const pages = buildInteractiveTranslationLayout(continuationLayout, {
    seg_page_9: 0,
    seg_page_10: 1,
  });
  assert.equal(pages[0]?.targetItems[0]?.leftPercent, 8);
  assert.equal(pages[1]?.targetItems[0]?.leftPercent, 8);
});

test("a page-wide OCR list offset is normalized without flattening genuine nested clauses", () => {
  const claimsLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [
      {
        pageNumber: 2,
        width: 1000,
        height: 1000,
        blocks: [{
          id: "claims-page-2",
          kind: "list",
          text: "1. A method",
          box2d: [120, 232, 600, 920],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_claims_2",
        }],
      },
      {
        pageNumber: 3,
        width: 1000,
        height: 1000,
        blocks: [{
          id: "claims-page-3",
          kind: "list",
          text: "12. A method",
          box2d: [120, 123, 600, 920],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_claims_3",
        }],
      },
      {
        pageNumber: 4,
        width: 1000,
        height: 1000,
        blocks: [
          {
            id: "claims-page-4",
            kind: "list",
            text: "23. A method",
            box2d: [120, 149, 260, 920],
            rotation: 0,
            readingOrder: 0,
            translate: true,
            segmentId: "seg_claims_4",
          },
          {
            id: "claims-page-4-nested",
            kind: "list",
            text: "receiving a connection",
            box2d: [280, 184, 420, 920],
            rotation: 0,
            readingOrder: 1,
            translate: true,
            segmentId: "seg_claims_4_nested",
          },
        ],
      },
    ],
  };

  const pages = buildInteractiveTranslationLayout(claimsLayout, {
    seg_claims_2: 0,
    seg_claims_3: 1,
    seg_claims_4: 2,
    seg_claims_4_nested: 3,
  });
  assert.equal(pages[0]?.targetItems[0]?.leftPercent, 12.3);
  assert.equal(pages[1]?.targetItems[0]?.leftPercent, 12.3);
  assert.equal(pages[2]?.targetItems[0]?.leftPercent, 14.9);
  assert.equal(pages[2]?.targetItems[1]?.leftPercent, 18.4);
});

test("media crop expands to include labels outside an incomplete figure box", () => {
  const incompleteFigure: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 4,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "partial-figure",
          kind: "figure",
          text: "",
          box2d: [260, 430, 620, 900],
          rotation: 0,
          readingOrder: 0,
          translate: false,
        },
        {
          id: "left-label",
          kind: "figure_text",
          text: "controller",
          box2d: [350, 110, 410, 260],
          rotation: 0,
          readingOrder: 1,
          translate: true,
          segmentId: "seg_left",
        },
        {
          id: "bottom-label",
          kind: "figure_text",
          text: "I/O device",
          box2d: [690, 700, 750, 860],
          rotation: 0,
          readingOrder: 2,
          translate: true,
          segmentId: "seg_bottom",
        },
      ],
    }],
  };

  const page = buildInteractiveTranslationLayout(incompleteFigure, {
    seg_left: 0,
    seg_bottom: 1,
  })[0]!;
  const media = page.targetItems[0]!;

  assert.equal(media.type, "media");
  if (media.type !== "media") return;
  assert.ok(media.cropBox2d[1] < 110);
  assert.ok(media.cropBox2d[2] > 750);
  assert.deepEqual(
    media.relatedBlocks.map(({ block }) => block.id),
    ["left-label", "bottom-label"],
  );
});

test("every translated page carries source header and footer bands", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
    seg_figure: 1,
    seg_0002: 2,
  })[0]!;

  assert.deepEqual(page.headerBandBox2d, [0, 0, 110, 1000]);
  assert.deepEqual(page.footerBandBox2d, [900, 0, 1000, 1000]);
});

test("headers and footers become live text items instead of page-band screenshots", () => {
  const bandLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 1,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "header-title",
          kind: "header",
          text: "国家知识产权局",
          box2d: [35, 260, 80, 740],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_header",
        },
        {
          id: "footer-page",
          kind: "footer",
          text: "2019. 4",
          box2d: [930, 30, 970, 130],
          rotation: 0,
          readingOrder: 1,
          translate: false,
        },
        {
          id: "header-logo-crop",
          kind: "figure",
          text: "",
          box2d: [10, 20, 95, 180],
          rotation: 0,
          readingOrder: 2,
          translate: false,
        },
      ],
    }],
  };
  const page = buildInteractiveTranslationLayout(bandLayout, { seg_header: 4 })[0]!;

  assert.deepEqual(
    page.headerItems.map(item => [item.type, item.block.id, item.segmentIndex]),
    [["text", "header-title", 4]],
  );
  assert.deepEqual(
    page.footerItems.map(item => [item.type, item.block.id, item.segmentIndex]),
    [["text", "footer-page", undefined]],
  );
  assert.deepEqual(page.targetItems, []);
  assert.ok((page.headerItems[0]?.topPercent || 0) + (page.headerItems[0]?.heightPercent || 0) <= 96);
  assert.ok((page.footerItems[0]?.topPercent || 0) + (page.footerItems[0]?.heightPercent || 0) <= 96);
});

test("translated footer labels receive enough width and height to wrap inside the page", () => {
  const footerLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 1,
      width: 1000,
      height: 1000,
      blocks: [{
        id: "publisher-footer",
        kind: "footer",
        text: "知识产权出版社出版",
        box2d: [948, 392, 966, 650],
        rotation: 0,
        readingOrder: 0,
        translate: true,
        segmentId: "seg_publisher",
      }],
    }],
  };
  const footer = buildInteractiveTranslationLayout(footerLayout, { seg_publisher: 0 })[0]!.footerItems[0]!;

  assert.equal(footer.leftPercent, 39.2);
  assert.equal(footer.widthPercent, 42);
  assert.ok(footer.heightPercent >= 18);
  assert.ok(footer.topPercent + footer.heightPercent <= 96);
});

test("table cells stay grouped with row, column, and merge metadata", () => {
  const tableLayout: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 1,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "cell-a",
          kind: "table",
          text: "编号",
          box2d: [200, 80, 260, 180],
          rotation: 0,
          readingOrder: 0,
          translate: true,
          segmentId: "seg_a",
          tableCell: { tableId: "prior-art", rowIndex: 0, columnIndex: 0, rowSpan: 2, columnSpan: 1 },
        },
        {
          id: "cell-b",
          kind: "table",
          text: "文件名称",
          box2d: [200, 180, 230, 760],
          rotation: 0,
          readingOrder: 1,
          translate: true,
          segmentId: "seg_b",
          tableCell: { tableId: "prior-art", rowIndex: 0, columnIndex: 1, rowSpan: 1, columnSpan: 1 },
        },
        {
          id: "cell-c",
          kind: "table",
          text: "CN 105841687A",
          box2d: [230, 180, 260, 760],
          rotation: 0,
          readingOrder: 2,
          translate: false,
          tableCell: { tableId: "prior-art", rowIndex: 1, columnIndex: 1, rowSpan: 1, columnSpan: 1 },
        },
      ],
    }],
  };
  const page = buildInteractiveTranslationLayout(tableLayout, { seg_a: 0, seg_b: 1 })[0]!;
  const table = page.targetItems[0]!;

  assert.equal(table.type, "table");
  if (table.type !== "table") return;
  assert.equal(table.tableId, "prior-art");
  assert.equal(table.rowCount, 2);
  assert.equal(table.columnCount, 2);
  assert.deepEqual(
    table.cells.map(cell => [
      cell.block.id,
      cell.segmentIndex,
      cell.rowIndex,
      cell.columnIndex,
      cell.rowSpan,
      cell.columnSpan,
    ]),
    [
      ["cell-a", 0, 0, 0, 2, 1],
      ["cell-b", 1, 0, 1, 1, 1],
      ["cell-c", undefined, 1, 1, 1, 1],
    ],
  );
});

test("figure-text-only pages preserve the original page as a media fallback", () => {
  const figureTextOnly: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 3,
      width: 1000,
      height: 1000,
      blocks: [{
        id: "label-only",
        kind: "figure_text",
        text: "FIG. 3B",
        box2d: [800, 400, 850, 600],
        rotation: 0,
        readingOrder: 0,
        translate: true,
        segmentId: "seg_label",
      }],
    }],
  };
  const page = buildInteractiveTranslationLayout(figureTextOnly, {
    seg_label: 7,
  })[0]!;
  const media = page.targetItems[0]!;

  assert.equal(media.type, "media");
  if (media.type !== "media") return;
  assert.equal(media.imageMode, "page");
  assert.equal(media.relatedBlocks[0]?.segmentIndex, 7);
});

test("upright translated diagrams rotate their editable label hotspots with the image", () => {
  const rotatedFigure: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 7,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "figure-7a",
          kind: "figure",
          text: "",
          box2d: [150, 50, 850, 950],
          rotation: 0,
          readingOrder: 0,
          translate: false,
        },
        ...[0, 1, 2, 3].map(index => ({
          id: `rotated-label-${index}`,
          kind: "figure_text" as const,
          text: `label ${index}`,
          box2d: [200 + index * 120, 100, 240 + index * 120, 260] as [number, number, number, number],
          rotation: 270 as const,
          readingOrder: index + 1,
          translate: true,
          segmentId: `seg_rotated_${index}`,
        })),
      ],
    }],
  };
  const page = buildInteractiveTranslationLayout(rotatedFigure, {
    seg_rotated_0: 0,
    seg_rotated_1: 1,
    seg_rotated_2: 2,
    seg_rotated_3: 3,
  })[0]!;
  const media = page.targetItems[0]!;

  assert.equal(media.type, "media");
  if (media.type !== "media") return;
  assert.equal(media.normalizationRotation, 90);
  assert.ok((media.relatedBlocks[0]?.topPercent ?? -1) >= 0);
  assert.ok((media.relatedBlocks[0]?.leftPercent ?? -1) >= 0);
  assert.ok((media.relatedBlocks[0]?.widthPercent || 0) > (media.relatedBlocks[0]?.heightPercent || 0));
});

test("tiny OCR figure fragments do not duplicate their enclosing diagram", () => {
  const fragmentedFigure: TranslationLayoutDocument = {
    ...layout,
    pages: [{
      pageNumber: 19,
      width: 1000,
      height: 1000,
      blocks: [
        {
          id: "full-figure",
          kind: "figure",
          text: "",
          box2d: [130, 180, 774, 926],
          rotation: 0,
          readingOrder: 0,
          translate: false,
        },
        {
          id: "second-diagram-on-the-same-drawings-page",
          kind: "figure",
          text: "",
          box2d: [200, 200, 400, 500],
          rotation: 0,
          readingOrder: 1,
          translate: false,
        },
        ...[306, 373, 424, 898].map((xMin, index) => ({
          id: `fragment-${index}`,
          kind: "figure" as const,
          text: "",
          box2d: [136, xMin, 148, xMin + 26] as [number, number, number, number],
          rotation: 0 as const,
          readingOrder: index + 2,
          translate: false,
        })),
        {
          id: "figure-label",
          kind: "figure_text",
          text: "防火墙",
          box2d: [654, 313, 666, 360],
          rotation: 270,
          readingOrder: 7,
          translate: true,
          segmentId: "seg_firewall",
        },
      ],
    }],
  };
  const page = buildInteractiveTranslationLayout(fragmentedFigure, { seg_firewall: 0 })[0]!;

  assert.deepEqual(
    page.targetItems.map(item => [item.type, item.block.id]),
    [["media", "full-figure"]],
  );
});

test("unmapped prose is omitted while preserved media remains visible", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
  })[0]!;

  assert.deepEqual(
    page.targetItems.map((entry) => [entry.type, entry.block.id]),
    [["text", "first"], ["media", "figure"]],
  );
});
