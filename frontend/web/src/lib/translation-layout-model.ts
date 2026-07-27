import type {
  TranslationLayoutBlock,
  TranslationLayoutDocument,
} from "@flowmind/contracts";

export interface InteractiveTranslationLayoutBlock {
  block: TranslationLayoutBlock;
  segmentIndex: number;
  leftPercent: number;
  widthPercent: number;
  gapPercent: number;
}

export interface InteractiveTranslationLayoutPage {
  pageNumber: number;
  sourceBlocks: InteractiveTranslationLayoutBlock[];
  targetBlocks: InteractiveTranslationLayoutBlock[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function placementForBlock(
  block: TranslationLayoutBlock,
  previousBottom: number,
): Pick<InteractiveTranslationLayoutBlock, "leftPercent" | "widthPercent" | "gapPercent"> {
  const [yMin, xMin, yMax, xMax] = block.box2d;
  const leftPercent = clamp(xMin / 10, 0, 72);
  const availableWidth = Math.max(12, 100 - leftPercent);
  const widthPercent = clamp((xMax - xMin) / 10, 12, availableWidth);
  const rawGap = Math.max(0, yMin - previousBottom) / 10;

  return {
    leftPercent,
    widthPercent,
    // The source coordinates still provide page rhythm, but large OCR gaps
    // must not recreate a fixed-height page that clips longer translations.
    gapPercent: clamp(rawGap, 0, 8),
  };
}

export function buildInteractiveTranslationLayout(
  layout: TranslationLayoutDocument,
  segmentIndexById: Readonly<Record<string, number>>,
): InteractiveTranslationLayoutPage[] {
  return layout.pages
    .slice()
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .map((page) => {
      const mappedBlocks = page.blocks
        .slice()
        .sort((left, right) => left.readingOrder - right.readingOrder)
        .flatMap((block) => {
          const segmentId = block.segmentId;
          const segmentIndex = segmentId === undefined ? undefined : segmentIndexById[segmentId];
          return typeof segmentIndex === "number" && Number.isInteger(segmentIndex) && segmentIndex >= 0
            ? [{ block, segmentIndex }]
            : [];
        });

      let previousBottom = 0;
      const targetBlocks = mappedBlocks.map(({ block, segmentIndex }) => {
        const placement = placementForBlock(block, previousBottom);
        previousBottom = Math.max(previousBottom, block.box2d[2]);
        return { block, segmentIndex, ...placement };
      });

      return {
        pageNumber: page.pageNumber,
        sourceBlocks: targetBlocks,
        targetBlocks,
      };
    });
}
