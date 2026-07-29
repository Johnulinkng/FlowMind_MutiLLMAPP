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

export interface InteractiveTranslationTextItem extends InteractiveTranslationLayoutBlock {
  type: "text";
}

export interface InteractiveTranslationMediaItem {
  type: "media";
  block: TranslationLayoutBlock;
  imageMode: "block" | "page";
  relatedBlocks: InteractiveTranslationLayoutBlock[];
  leftPercent: number;
  widthPercent: number;
  gapPercent: number;
}

export type InteractiveTranslationLayoutItem =
  | InteractiveTranslationTextItem
  | InteractiveTranslationMediaItem;

export interface InteractiveTranslationLayoutPage {
  pageNumber: number;
  sourceBlocks: InteractiveTranslationLayoutBlock[];
  targetItems: InteractiveTranslationLayoutItem[];
}

const MEDIA_KINDS = new Set<TranslationLayoutBlock["kind"]>([
  "figure",
  "formula",
  "barcode",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function usesReadableFlowWidth(block: TranslationLayoutBlock): boolean {
  switch (block.kind) {
    case "title":
    case "heading":
    case "paragraph":
    case "list":
    case "table":
    case "header":
    case "footer":
    case "other":
      return true;
    case "figure_text":
    case "formula":
    case "figure":
    case "barcode":
      return false;
  }
}

function placementForBlock(
  block: TranslationLayoutBlock,
  previousBottom: number,
): Pick<InteractiveTranslationLayoutBlock, "leftPercent" | "widthPercent" | "gapPercent"> {
  const [yMin, xMin, , xMax] = block.box2d;
  const rawLeftPercent = xMin / 10;
  const rawWidthPercent = (xMax - xMin) / 10;
  const leftPercent = usesReadableFlowWidth(block)
    ? clamp(rawLeftPercent, 4, 10)
    : clamp(rawLeftPercent, 0, 72);
  const availableWidth = Math.max(12, 96 - leftPercent);
  const minimumWidth = usesReadableFlowWidth(block)
    ? Math.min(84, availableWidth)
    : Math.min(24, availableWidth);
  const widthPercent = clamp(rawWidthPercent, minimumWidth, availableWidth);
  const rawGap = Math.max(0, yMin - previousBottom) / 10;

  return {
    leftPercent,
    widthPercent,
    // Coordinates preserve page rhythm, but the target remains a flowing
    // document so a longer translation can never be clipped by a fixed page.
    gapPercent: clamp(rawGap, 0, 8),
  };
}

function distanceBetweenBlocks(
  left: TranslationLayoutBlock,
  right: TranslationLayoutBlock,
): number {
  const leftY = (left.box2d[0] + left.box2d[2]) / 2;
  const leftX = (left.box2d[1] + left.box2d[3]) / 2;
  const rightY = (right.box2d[0] + right.box2d[2]) / 2;
  const rightX = (right.box2d[1] + right.box2d[3]) / 2;
  return Math.hypot(leftY - rightY, leftX - rightX);
}

function makePageFallbackBlock(pageNumber: number): TranslationLayoutBlock {
  return {
    id: `page-${pageNumber}-figure-fallback`,
    kind: "figure",
    text: "",
    box2d: [0, 0, 1000, 1000],
    rotation: 0,
    readingOrder: 0,
    translate: false,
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
      const orderedBlocks = page.blocks
        .slice()
        .sort((left, right) => left.readingOrder - right.readingOrder);
      const mappedBlocks = orderedBlocks.flatMap((block) => {
        const segmentId = block.segmentId;
        const segmentIndex = segmentId === undefined ? undefined : segmentIndexById[segmentId];
        return typeof segmentIndex === "number" && Number.isInteger(segmentIndex) && segmentIndex >= 0
          ? [{ block, segmentIndex }]
          : [];
      });
      const figureTextBlocks = mappedBlocks.filter(({ block }) => block.kind === "figure_text");
      const proseBlocks = mappedBlocks.filter(({ block }) => block.kind !== "figure_text");
      const mediaBlocks = orderedBlocks.filter((block) => MEDIA_KINDS.has(block.kind));

      // Some OCR providers return the labels of a drawing but omit the enclosing
      // figure box. Preserve that drawing with a full-page fallback rather than
      // silently exporting a page of disconnected labels.
      const effectiveMediaBlocks = mediaBlocks.length > 0
        ? mediaBlocks
        : figureTextBlocks.length > 0 && proseBlocks.length === 0
          ? [makePageFallbackBlock(page.pageNumber)]
          : [];

      const relatedByMediaId = new Map<string, typeof figureTextBlocks>();
      for (const media of effectiveMediaBlocks) relatedByMediaId.set(media.id, []);
      for (const figureText of figureTextBlocks) {
        const closest = effectiveMediaBlocks
          .slice()
          .sort((left, right) =>
            distanceBetweenBlocks(figureText.block, left) - distanceBetweenBlocks(figureText.block, right)
          )[0];
        if (closest) relatedByMediaId.get(closest.id)?.push(figureText);
      }

      const groupedFigureTextIds = new Set(
        [...relatedByMediaId.values()].flat().map(({ block }) => block.id),
      );
      const itemSeeds: Array<
        | { type: "text"; block: TranslationLayoutBlock; segmentIndex: number }
        | { type: "media"; block: TranslationLayoutBlock }
      > = [
        ...mappedBlocks
          .filter(({ block }) => !groupedFigureTextIds.has(block.id))
          .map(({ block, segmentIndex }) => ({ type: "text" as const, block, segmentIndex })),
        ...effectiveMediaBlocks.map((block) => ({ type: "media" as const, block })),
      ].sort((left, right) => {
        if (left.block.readingOrder !== right.block.readingOrder) {
          return left.block.readingOrder - right.block.readingOrder;
        }
        return left.block.box2d[0] - right.block.box2d[0];
      });

      let previousBottom = 0;
      const targetItems = itemSeeds.map((seed): InteractiveTranslationLayoutItem => {
        const placement = placementForBlock(seed.block, previousBottom);
        previousBottom = Math.max(previousBottom, seed.block.box2d[2]);
        if (seed.type === "text") {
          return { ...seed, ...placement };
        }
        const relatedBlocks = (relatedByMediaId.get(seed.block.id) || []).map(
          ({ block, segmentIndex }) => ({
            block,
            segmentIndex,
            leftPercent: 0,
            widthPercent: 100,
            gapPercent: 0,
          }),
        );
        return {
          ...seed,
          imageMode: mediaBlocks.length > 0 ? "block" : "page",
          relatedBlocks,
          ...placement,
        };
      });

      const mediaSourceBlocks = effectiveMediaBlocks.flatMap((block) => {
        const related = relatedByMediaId.get(block.id)?.[0];
        return related ? [{ block, segmentIndex: related.segmentIndex }] : [];
      });
      const sourceBlocks = [...mappedBlocks, ...mediaSourceBlocks]
        .sort((left, right) => left.block.readingOrder - right.block.readingOrder)
        .map(({ block, segmentIndex }) => ({
          block,
          segmentIndex,
          leftPercent: block.box2d[1] / 10,
          widthPercent: (block.box2d[3] - block.box2d[1]) / 10,
          gapPercent: 0,
        }));

      return {
        pageNumber: page.pageNumber,
        sourceBlocks,
        targetItems,
      };
    });
}
