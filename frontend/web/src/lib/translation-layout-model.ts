import {
  resolveTranslationLayoutFigureNormalizationRotation,
  resolveTranslationLayoutColumnPlan,
  resolveTranslationLayoutMediaGroup,
  resolveTranslationLayoutPageBand,
  resolveTranslationLayoutPrimaryMediaBlocks,
  resolveTranslationLayoutVisualBox,
  type TranslationLayoutBox,
  type TranslationLayoutNormalizationRotation,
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

export interface InteractiveTranslationTableCell {
  block: TranslationLayoutBlock;
  segmentIndex?: number;
  rowIndex: number;
  columnIndex: number;
  rowSpan: number;
  columnSpan: number;
}

export interface InteractiveTranslationTableItem {
  type: "table";
  block: TranslationLayoutBlock;
  tableId: string;
  cells: InteractiveTranslationTableCell[];
  rowCount: number;
  columnCount: number;
  leftPercent: number;
  widthPercent: number;
  gapPercent: number;
}

export interface InteractiveTranslationMediaItem {
  type: "media";
  block: TranslationLayoutBlock;
  imageMode: "block" | "page";
  cropBox2d: TranslationLayoutBox;
  relatedBlocks: InteractiveTranslationMediaText[];
  normalizationRotation: TranslationLayoutNormalizationRotation;
  leftPercent: number;
  widthPercent: number;
  gapPercent: number;
}

export type InteractiveTranslationLayoutItem =
  | InteractiveTranslationTextItem
  | InteractiveTranslationTableItem
  | InteractiveTranslationMediaItem;

export interface InteractiveTranslationBandItem {
  type: "text" | "media";
  block: TranslationLayoutBlock;
  segmentIndex?: number;
  topPercent: number;
  leftPercent: number;
  widthPercent: number;
  heightPercent: number;
}

export interface InteractiveTranslationLayoutPage {
  pageNumber: number;
  headerBandBox2d: TranslationLayoutBox;
  footerBandBox2d: TranslationLayoutBox;
  headerItems: InteractiveTranslationBandItem[];
  footerItems: InteractiveTranslationBandItem[];
  sourceBlocks: InteractiveTranslationLayoutBlock[];
  targetItems: InteractiveTranslationLayoutItem[];
  bodyColumnCount: 1 | 2;
  targetColumns: InteractiveTranslationLayoutItem[][];
}

const MEDIA_KINDS = new Set<TranslationLayoutBlock["kind"]>([
  "figure",
  "formula",
  "barcode",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeRelativeBox(
  box: Pick<InteractiveTranslationMediaText, "topPercent" | "leftPercent" | "widthPercent" | "heightPercent">,
  rotation: TranslationLayoutNormalizationRotation,
) {
  if (rotation === 90) {
    return {
      topPercent: box.leftPercent,
      leftPercent: 100 - box.topPercent - box.heightPercent,
      widthPercent: box.heightPercent,
      heightPercent: box.widthPercent,
    };
  }
  if (rotation === 270) {
    return {
      topPercent: 100 - box.leftPercent - box.widthPercent,
      leftPercent: box.topPercent,
      widthPercent: box.heightPercent,
      heightPercent: box.widthPercent,
    };
  }
  return box;
}

function unionBoxes(blocks: readonly TranslationLayoutBlock[]): TranslationLayoutBox {
  const boxes = blocks.map(resolveTranslationLayoutVisualBox);
  return [
    Math.min(...boxes.map(box => box[0])),
    Math.min(...boxes.map(box => box[1])),
    Math.max(...boxes.map(box => box[2])),
    Math.max(...boxes.map(box => box[3])),
  ];
}

function blockInPageBand(
  block: TranslationLayoutBlock,
  headerBand: TranslationLayoutBox,
  footerBand: TranslationLayoutBox,
): "header" | "footer" | null {
  if (block.kind === "header") return "header";
  if (block.kind === "footer") return "footer";
  if (!MEDIA_KINDS.has(block.kind)) return null;
  const visualBox = resolveTranslationLayoutVisualBox(block);
  const centerY = (visualBox[0] + visualBox[2]) / 2;
  if (centerY <= headerBand[2]) return "header";
  if (centerY >= footerBand[0]) return "footer";
  return null;
}

function buildBandItems(
  blocks: readonly TranslationLayoutBlock[],
  bandBox: TranslationLayoutBox,
  segmentIndexById: Readonly<Record<string, number>>,
): InteractiveTranslationBandItem[] {
  const bandHeight = Math.max(1, bandBox[2] - bandBox[0]);
  return blocks
    // Header/footer bands intentionally contain live text only. Media classified
    // inside a page band is frequently a partial logo or a screenshot crop; body
    // media remains available through the normal translated-image flow.
    .filter(block => !MEDIA_KINDS.has(block.kind) && Boolean(block.text.trim()))
    .map(block => {
      const visualBox = resolveTranslationLayoutVisualBox(block);
      const segmentIndex = block.segmentId === undefined
        ? undefined
        : segmentIndexById[block.segmentId];
      const heightPercent = clamp(
        ((visualBox[2] - visualBox[0]) / bandHeight) * 100,
        block.translate ? 18 : 4,
        88,
      );
      const rawTopPercent = ((visualBox[0] - bandBox[0]) / bandHeight) * 100;
      const leftPercent = clamp(visualBox[1] / 10, 0, 100);
      const rawWidthPercent = (visualBox[3] - visualBox[1]) / 10;
      return {
        type: "text" as const,
        block,
        ...(typeof segmentIndex === "number" && Number.isInteger(segmentIndex) && segmentIndex >= 0
          ? { segmentIndex }
          : {}),
        // Keep live text inside the band rather than letting a translated label
        // descend through the header/footer rule. The rule itself is rendered
        // separately, so this preserves editable text without covering it.
        topPercent: clamp(rawTopPercent, 4, Math.max(4, 96 - heightPercent)),
        leftPercent,
        // A short CJK footer label often expands to a much longer Latin phrase.
        // Give translated band text a readable lane so it wraps inside the page
        // instead of descending through the clipped bottom edge.
        widthPercent: clamp(
          Math.max(rawWidthPercent, block.translate ? 42 : 2),
          2,
          Math.max(2, 100 - leftPercent),
        ),
        heightPercent,
      };
    })
    .sort((left, right) => left.block.readingOrder - right.block.readingOrder);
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

function resolveDocumentBodyLeftPercent(layout: TranslationLayoutDocument): number {
  const candidates = layout.pages
    .flatMap(page => page.blocks)
    .filter(block =>
      block.kind === "paragraph"
      || block.kind === "list"
      || block.kind === "table"
      || block.kind === "other"
    )
    .map(block => resolveTranslationLayoutVisualBox(block)[1] / 10)
    .filter(value => Number.isFinite(value) && value >= 2 && value <= 40)
    .sort((left, right) => left - right);
  if (candidates.length === 0) return 8;
  const lowerQuartile = candidates[Math.floor((candidates.length - 1) * 0.25)] ?? 8;
  return clamp(lowerQuartile, 4, 16);
}

function resolveDocumentListLeftPercent(layout: TranslationLayoutDocument): number {
  const pageBaselines = layout.pages
    .map(page => page.blocks
      .filter(block => block.kind === "list")
      .map(block => resolveTranslationLayoutVisualBox(block)[1] / 10)
      .filter(value => Number.isFinite(value) && value >= 2 && value <= 40)
      .sort((left, right) => left - right)[0])
    .filter((value): value is number => typeof value === "number")
    .sort((left, right) => left - right);
  if (pageBaselines.length === 0) return resolveDocumentBodyLeftPercent(layout);
  const lowerQuartile = pageBaselines[Math.floor((pageBaselines.length - 1) * 0.25)] ?? 8;
  return clamp(lowerQuartile, 4, 20);
}

function resolvePageListLeftShiftPercent(
  blocks: readonly TranslationLayoutBlock[],
  documentListLeftPercent: number,
): number {
  const pageLefts = blocks
    .filter(block => block.kind === "list")
    .map(block => resolveTranslationLayoutVisualBox(block)[1] / 10)
    .filter(value => Number.isFinite(value))
    .sort((left, right) => left - right);
  const pageLeft = pageLefts[0];
  if (pageLeft === undefined || pageLeft <= documentListLeftPercent + 6) return 0;
  return pageLeft - documentListLeftPercent;
}

function placementForBlock(
  block: TranslationLayoutBlock,
  previousBottom: number,
  documentBodyLeftPercent: number,
  documentListLeftPercent: number,
  pageListLeftShiftPercent: number,
): Pick<InteractiveTranslationLayoutBlock, "leftPercent" | "widthPercent" | "gapPercent"> {
  const [yMin, xMin, , xMax] = block.box2d;
  const rawLeftPercent = xMin / 10;
  const rawWidthPercent = (xMax - xMin) / 10;
  const leftPercent = block.kind === "paragraph" || block.kind === "other"
    ? documentBodyLeftPercent
    : block.kind === "list"
      ? clamp(
        rawLeftPercent - pageListLeftShiftPercent,
        Math.max(documentBodyLeftPercent, documentListLeftPercent),
        Math.max(documentBodyLeftPercent, documentListLeftPercent) + 8,
      )
      : block.kind === "table"
        ? clamp(rawLeftPercent, documentBodyLeftPercent, documentBodyLeftPercent + 4)
        : usesReadableFlowWidth(block)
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
  const documentBodyLeftPercent = resolveDocumentBodyLeftPercent(layout);
  const documentListLeftPercent = resolveDocumentListLeftPercent(layout);
  return layout.pages
    .slice()
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .map((page) => {
      const orderedBlocks = page.blocks
        .slice()
        .sort((left, right) => left.readingOrder - right.readingOrder);
      const headerBand = resolveTranslationLayoutPageBand(page, "header");
      const footerBand = resolveTranslationLayoutPageBand(page, "footer");
      const bandByBlockId = new Map(
        orderedBlocks
          .map(block => [block.id, blockInPageBand(block, headerBand, footerBand)] as const)
          .filter((entry): entry is readonly [string, "header" | "footer"] => entry[1] !== null),
      );
      const bodyBlocks = orderedBlocks.filter(block => !bandByBlockId.has(block.id));
      const bodyColumnPlan = resolveTranslationLayoutColumnPlan(bodyBlocks);
      const bodyOrderByBlockId = new Map(
        bodyColumnPlan.orderedBlocks.map((block, index) => [block.id, index]),
      );
      const pageListLeftShiftPercent = resolvePageListLeftShiftPercent(
        bodyBlocks,
        documentListLeftPercent,
      );
      const mappedBlocks = orderedBlocks.flatMap((block) => {
        const segmentId = block.segmentId;
        const segmentIndex = segmentId === undefined ? undefined : segmentIndexById[segmentId];
        return typeof segmentIndex === "number" && Number.isInteger(segmentIndex) && segmentIndex >= 0
          ? [{ block, segmentIndex }]
          : [];
      });
      const mappedBodyBlocks = mappedBlocks.filter(({ block }) => !bandByBlockId.has(block.id));
      const figureTextBlocks = mappedBodyBlocks.filter(({ block }) => block.kind === "figure_text");
      const proseBlocks = mappedBodyBlocks.filter(({ block }) =>
        block.kind !== "figure_text" && block.kind !== "table"
      );
      const primaryMediaIds = new Set(
        resolveTranslationLayoutPrimaryMediaBlocks(page).map(block => block.id),
      );
      const mediaBlocks = bodyBlocks.filter((block) =>
        MEDIA_KINDS.has(block.kind) && primaryMediaIds.has(block.id)
      );

      // Some OCR providers return the labels of a drawing but omit the enclosing
      // figure box. Preserve that drawing with a full-page fallback rather than
      // silently exporting a page of disconnected labels.
      const effectiveMediaBlocks = mediaBlocks.length > 0
        ? mediaBlocks
        : figureTextBlocks.length > 0
          && proseBlocks.length === 0
          && !bodyBlocks.some(block => block.kind === "table")
          ? [makePageFallbackBlock(page.pageNumber)]
          : [];

      const relatedByMediaId = new Map<string, typeof figureTextBlocks>();
      const cropByMediaId = new Map<string, TranslationLayoutBox>();
      const normalizationByMediaId = new Map<string, TranslationLayoutNormalizationRotation>();
      for (const media of effectiveMediaBlocks) relatedByMediaId.set(media.id, []);
      if (mediaBlocks.length === 0 && effectiveMediaBlocks.length > 0) {
        const fallback = effectiveMediaBlocks[0]!;
        relatedByMediaId.set(fallback.id, figureTextBlocks);
        cropByMediaId.set(fallback.id, [headerBand[2], 0, footerBand[0], 1000]);
        normalizationByMediaId.set(
          fallback.id,
          resolveTranslationLayoutFigureNormalizationRotation(
            bodyBlocks.filter(block => block.kind === "figure_text"),
          ),
        );
      } else {
        for (const media of effectiveMediaBlocks) {
          const group = resolveTranslationLayoutMediaGroup(page, media.id);
          cropByMediaId.set(media.id, group?.cropBox2d ?? media.box2d);
          const relatedIds = new Set(group?.figureTextBlockIds ?? []);
          normalizationByMediaId.set(
            media.id,
            resolveTranslationLayoutFigureNormalizationRotation(
              bodyBlocks.filter(block => relatedIds.has(block.id)),
            ),
          );
          relatedByMediaId.set(
            media.id,
            figureTextBlocks.filter(({ block }) => relatedIds.has(block.id)),
          );
        }
      }

      const groupedFigureTextIds = new Set(
        [...relatedByMediaId.values()].flat().map(({ block }) => block.id),
      );
      const tableGroups = new Map<string, TranslationLayoutBlock[]>();
      for (const block of bodyBlocks.filter(candidate => candidate.kind === "table")) {
        const tableId = block.tableCell?.tableId || block.id;
        const group = tableGroups.get(tableId) || [];
        group.push(block);
        tableGroups.set(tableId, group);
      }
      const tableSeeds = [...tableGroups.entries()].map(([tableId, cells]) => {
        const sortedCells = cells.slice().sort((left, right) => {
          const rowDelta = (left.tableCell?.rowIndex || 0) - (right.tableCell?.rowIndex || 0);
          if (rowDelta !== 0) return rowDelta;
          return (left.tableCell?.columnIndex || 0) - (right.tableCell?.columnIndex || 0);
        });
        const first = sortedCells[0]!;
        const box2d = unionBoxes(sortedCells);
        return {
          type: "table" as const,
          tableId,
          block: { ...first, box2d },
          cells: sortedCells,
        };
      });
      const itemSeeds: Array<
        | { type: "text"; block: TranslationLayoutBlock; segmentIndex: number }
        | { type: "table"; block: TranslationLayoutBlock; tableId: string; cells: TranslationLayoutBlock[] }
        | { type: "media"; block: TranslationLayoutBlock }
      > = [
        ...mappedBodyBlocks
          .filter(({ block }) =>
            block.kind !== "table"
            && !groupedFigureTextIds.has(block.id)
            && !MEDIA_KINDS.has(block.kind)
          )
          .map(({ block, segmentIndex }) => ({ type: "text" as const, block, segmentIndex })),
        ...tableSeeds,
        ...effectiveMediaBlocks.map((block) => ({ type: "media" as const, block })),
      ].sort((left, right) => {
        const leftOrder = bodyOrderByBlockId.get(left.block.id) ?? left.block.readingOrder;
        const rightOrder = bodyOrderByBlockId.get(right.block.id) ?? right.block.readingOrder;
        if (leftOrder !== rightOrder) return leftOrder - rightOrder;
        return left.block.box2d[0] - right.block.box2d[0];
      });

      const previousBottomByColumn = [0, 0];
      const targetItemEntries = itemSeeds.map((seed): {
        item: InteractiveTranslationLayoutItem;
        columnIndex: 0 | 1;
      } => {
        const columnIndex = bodyColumnPlan.columnIndexByBlockId[seed.block.id] ?? 0;
        const cropBox2d = seed.type === "media"
          ? cropByMediaId.get(seed.block.id) ?? seed.block.box2d
          : seed.block.box2d;
        const placementBlock = cropBox2d === seed.block.box2d
          ? seed.block
          : { ...seed.block, box2d: cropBox2d };
        const placement = placementForBlock(
          placementBlock,
          previousBottomByColumn[columnIndex] || 0,
          documentBodyLeftPercent,
          documentListLeftPercent,
          pageListLeftShiftPercent,
        );
        previousBottomByColumn[columnIndex] = Math.max(
          previousBottomByColumn[columnIndex] || 0,
          cropBox2d[2],
        );
        const columnPlacement = bodyColumnPlan.columnCount === 2
          ? { ...placement, leftPercent: 0, widthPercent: 100 }
          : placement;
        if (seed.type === "text") {
          return { item: { ...seed, ...columnPlacement }, columnIndex };
        }
        if (seed.type === "table") {
          const cells = seed.cells.map((block) => {
            const tableCell = block.tableCell;
            const segmentIndex = block.segmentId === undefined
              ? undefined
              : segmentIndexById[block.segmentId];
            return {
              block,
              ...(typeof segmentIndex === "number" && Number.isInteger(segmentIndex) && segmentIndex >= 0
                ? { segmentIndex }
                : {}),
              rowIndex: tableCell?.rowIndex || 0,
              columnIndex: tableCell?.columnIndex || 0,
              rowSpan: tableCell?.rowSpan || 1,
              columnSpan: tableCell?.columnSpan || 1,
            };
          });
          return {
            columnIndex,
            item: {
              type: "table",
              block: seed.block,
              tableId: seed.tableId,
              cells,
              rowCount: Math.max(...cells.map(cell => cell.rowIndex + cell.rowSpan), 1),
              columnCount: Math.max(...cells.map(cell => cell.columnIndex + cell.columnSpan), 1),
              ...columnPlacement,
            },
          };
        }
        const cropHeight = Math.max(1, cropBox2d[2] - cropBox2d[0]);
        const cropWidth = Math.max(1, cropBox2d[3] - cropBox2d[1]);
        const normalizationRotation = normalizationByMediaId.get(seed.block.id) || 0;
        const relatedBlocks = (relatedByMediaId.get(seed.block.id) || []).map(
          ({ block, segmentIndex }) => {
            const visualBox = resolveTranslationLayoutVisualBox(block);
            const relativeBox = normalizeRelativeBox({
              topPercent: clamp(((visualBox[0] - cropBox2d[0]) / cropHeight) * 100, 0, 100),
              leftPercent: clamp(((visualBox[1] - cropBox2d[1]) / cropWidth) * 100, 0, 100),
              widthPercent: clamp(((visualBox[3] - visualBox[1]) / cropWidth) * 100, 2, 100),
              heightPercent: clamp(((visualBox[2] - visualBox[0]) / cropHeight) * 100, 2, 100),
            }, normalizationRotation);
            return {
              block,
              segmentIndex,
              topPercent: clamp(relativeBox.topPercent, 0, 100),
              leftPercent: clamp(relativeBox.leftPercent, 0, 100),
              widthPercent: clamp(relativeBox.widthPercent, 2, 100),
              heightPercent: clamp(relativeBox.heightPercent, 2, 100),
              gapPercent: 0,
            };
          },
        );
        return {
          columnIndex,
          item: {
            ...seed,
            imageMode: mediaBlocks.length > 0 ? "block" : "page",
            cropBox2d,
            relatedBlocks,
            normalizationRotation,
            ...columnPlacement,
          },
        };
      });
      const targetItems = targetItemEntries.map(({ item }) => item);
      const targetColumns = bodyColumnPlan.columnCount === 2
        ? ([0, 1] as const).map(columnIndex => targetItemEntries
          .filter(entry => entry.columnIndex === columnIndex)
          .map(entry => entry.item))
        : [targetItems];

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
        headerBandBox2d: headerBand,
        footerBandBox2d: footerBand,
        headerItems: buildBandItems(
          orderedBlocks.filter(block => bandByBlockId.get(block.id) === "header"),
          headerBand,
          segmentIndexById,
        ),
        footerItems: buildBandItems(
          orderedBlocks.filter(block => bandByBlockId.get(block.id) === "footer"),
          footerBand,
          segmentIndexById,
        ),
        sourceBlocks,
        targetItems,
        bodyColumnCount: bodyColumnPlan.columnCount,
        targetColumns,
      };
    });
}
