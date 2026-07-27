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
          readingOrder: 2,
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
    seg_0002: 1,
  });

  assert.deepEqual(pages.map((page) => page.pageNumber), [1, 2]);
  assert.deepEqual(
    pages[0]?.targetBlocks.map((entry) => [entry.block.id, entry.segmentIndex]),
    [["first", 0], ["later", 1]],
  );
  assert.equal(pages[0]?.sourceBlocks, pages[0]?.targetBlocks);
});

test("interactive translation layout uses flowing widths and bounded gaps", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
    seg_0002: 1,
  })[0]!;

  assert.equal(page.targetBlocks[0]?.leftPercent, 6);
  assert.equal(page.targetBlocks[0]?.widthPercent, 88);
  assert.equal(page.targetBlocks[0]?.gapPercent, 8);
  assert.equal(page.targetBlocks[1]?.gapPercent, 8);
  assert.equal("heightPercent" in page.targetBlocks[0]!, false);
});

test("prose blocks expand to a readable width instead of preserving a narrow OCR column", () => {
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

  const block = buildInteractiveTranslationLayout(narrowLayout, {
    seg_narrow: 0,
  })[0]!.targetBlocks[0]!;

  assert.equal(block.leftPercent, 10);
  assert.equal(block.widthPercent, 84);
});

test("interactive translation layout ignores blocks without a translated segment", () => {
  const page = buildInteractiveTranslationLayout(layout, {
    seg_0001: 0,
  })[0]!;

  assert.deepEqual(page.targetBlocks.map((entry) => entry.block.id), ["first"]);
});
