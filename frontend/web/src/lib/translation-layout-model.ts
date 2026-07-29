import {
  resolveTranslationLayoutMediaGroup,
  resolveTranslationLayoutPageBand,
  resolveTranslationLayoutVisualBox,
  type TranslationLayoutBox,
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

export interface InteractiveTranslationMediaText extends InteractiveTranslationLayoutBlock {
  topPercent: number;
  heightPercent: number;
}

export interface InteractiveTranslationTextItem extends InteractiveTranslationLayoutBlock {
  type: "text";
}

export interface InteractiveTranslationMediaItem {
  type: "media";
  block: TranslationLayoutBlock;
  imageMode: "block" | "page";
  cropBox2d: TranslationLayoutBox;
  relatedBlocks: InteractiveTranslationMediaText[];
  leftPercent: number;
  widthPercent: number;
  gapPercent: number;
}

export type InteractiveTranslationLayoutItem =
  | InteractiveTranslationTextItem
  | InteractiveTranslationMediaItem;

export interface InteractiveTranslationLayoutPage {
  pageNumber: number;
  headerBandBox2d: TranslationLayoutBox;
  footerBandBox2d: TranslationLayoutBox;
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

function preservesSourceIndent(block: TranslationLayoutBlock): boolean {
  return block.kind === "paragraph"
    || block.kind === "list"
    || block.kind === "table"
    || block.kind === "other";
}

function placementForBlock(
  block: TranslationLayoutBlock,
  previousBottom: number,
): Pick<InteractiveTranslationLayoutBlock, "leftPercent" | "widthPercent" | "gapPercent"> {
  const [yMin, xMin, , xMax] = block.box2d;
  const rawLeftPercent = xMin / 10;
  const rawWidthPercent = (xMax - xMin) / 10;
  const leftPercent = usesReadableFlowWidth(block)
    ? clamp(rawLeftPercent, 4, preservesSourceIndent(block) ? 28 : 10)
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
      const cropByMediaId = new Map<string, TranslationLayoutBox>();
      for (const media of effectiveMediaBlocks) relatedByMediaId.set(media.id, []);
      if (mediaBlocks.length === 0 && effectiveMediaBlocks.length > 0) {
        const fallback = effectiveMediaBlocks[0]!;
        relatedByMediaId.set(fallback.id, figureTextBlocks);
        const headerBand = resolveTranslationLayoutPageBand(page, "header");
        const footerBand = resolveTranslationLayoutPageBand(page, "footer");
        cropByMediaId.set(fallback.id, [headerBand[2], 0, footerBand[0], 1000]);
      } else {
        for (const media of effectiveMediaBlocks) {
          const group = resolveTranslationLayoutMediaGroup(page, media.id);
          cropByMediaId.set(media.id, group?.cropBox2d ?? media.box2d);
          const relatedIds = new Set(group?.figureTextBlockIds ?? []);
          relatedByMediaId.set(
            media.id,
            figureTextBlocks.filter(({ block }) => relatedIds.has(block.id)),
          );
        }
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
        const cropBox2d = seed.type === "media"
          ? cropByMediaId.get(seed.block.id) ?? seed.block.box2d
          : seed.block.box2d;
        const placementBlock = cropBox2d === seed.block.box2d
          ? seed.block
          : { ...seed.block, box2d: cropBox2d };
        const placement = placementForBlock(placementBlock, previousBottom);
        previousBottom = Math.max(previousBottom, cropBox2d[2]);
        if (seed.type === "text") {
          return { ...seed, ...placement };
        }
        const cropHeight = Math.max(1, cropBox2d[2] - cropBox2d[0]);
        const cropWidth = Math.max(1, cropBox2d[3] - cropBox2d[1]);
        const relatedBlocks = (relatedByMediaId.get(seed.block.id) || []).map(
          ({ block, segmentIndex }) => {
            const visualBox = resolveTranslationLayoutVisualBox(block);
            return {
              block,
              segmentIndex,
              topPercent: clamp(((visualBox[0] - cropBox2d[0]) / cropHeight) * 100, 0, 100),
              leftPercent: clamp(((visualBox[1] - cropBox2d[1]) / cropWidth) * 100, 0, 100),
              widthPercent: clamp(((visualBox[3] - visualBox[1]) / cropWidth) * 100, 2, 100),
              heightPercent: clamp(((visualBox[2] - visualBox[0]) / cropHeight) * 100, 2, 100),
              gapPercent: 0,
            };
          },
        );
        return {
          ...seed,
          imageMode: mediaBlocks.length > 0 ? "block" : "page",
          cropBox2d,
          relatedBlocks,
          ...placement,
        };
      });

      const mediaSourceBlocks = effectiveMediaBlocks.flatMap((block) => {
        const related = relatedByMediaId.get(block.id)?.[0];
        const cropBox2d = cropByMediaId.get(block.id) ?? block.box2d;
        return related
          ? [{ block: { ...block, box2d: cropBox2d }, segmentIndex: related.segmentIndex }]
          : [];
      });
      const sourceBlocks = [...mappedBlocks, ...mediaSourceBlocks]
        .sort((left, right) => left.block.readingOrder - right.block.readingOrder)
        .map(({ block, segmentIndex }) => {
          const visualBox = resolveTranslationLayoutVisualBox(block);
          return {
            block: visualBox === block.box2d ? block : { ...block, box2d: visualBox },
            segmentIndex,
            leftPercent: visualBox[1] / 10,
            widthPercent: (visualBox[3] - visualBox[1]) / 10,
            gapPercent: 0,
          };
        });

      return {
        pageNumber: page.pageNumber,
        headerBandBox2d: resolveTranslationLayoutPageBand(page, "header"),
        footerBandBox2d: resolveTranslationLayoutPageBand(page, "footer"),
        sourceBlocks,
        targetItems,
      };
    });
}
