export type ServiceState = "healthy" | "degraded" | "offline" | "unknown";
export type UserRole = "admin" | "lawyer" | "user" | "viewer";

export interface AppMeta {
  name: string;
  stage: string;
  frontendApp: string;
  backendApp: string;
  deploymentTarget: string;
  storageMode: "mongodb";
  allowRegistration: boolean;
  proxyBaseUrlConfigured: boolean;
}

export interface LlmModel {
  id: string;
  label: string;
  provider: string;
  description: string;
  supportsImage: boolean;
  supportsSearch: boolean;
}

export interface ModelHealthStatus {
  ok: boolean | null;
  label: string;
  error: string;
}

export interface ServiceHealth {
  name: string;
  state: ServiceState;
  detail: string;
}

export interface HealthSnapshot {
  ok: boolean;
  checkedAt: string;
  services: ServiceHealth[];
  modelStatuses: Record<string, ModelHealthStatus>;
}

export interface UserProfile {
  id: string;
  displayName: string;
  email: string;
  phone: string;
  role: UserRole;
  orgId: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface SessionPayload {
  user: UserProfile | null;
  storageMode: "mongodb";
}

export interface DashboardSummary {
  requestCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  searchCount: number;
  imageCount: number;
  responseCost: number;
  averageDurationMs: number;
  lastSeen: string | null;
  userCount?: number;
  activeUsers?: number;
}

export interface DailyUsagePoint {
  day: string;
  label: string;
  requestCount: number;
  totalTokens: number;
  responseCost: number;
}

export interface ModelMixItem {
  modelId: string;
  label: string;
  provider: string;
  count: number;
  successCount: number;
  totalTokens: number;
  responseCost: number;
  successRate: number;
}

export interface ProviderMixItem {
  provider: string;
  count: number;
  totalTokens: number;
  responseCost: number;
}

export interface FeatureMixItem {
  label: string;
  value: number;
}

export interface UserLeaderboardItem {
  userId: string;
  requestCount: number;
  successCount: number;
  totalTokens: number;
  responseCost: number;
  durationTotal: number;
  lastSeen: string | null;
  displayName: string;
  role: UserRole;
  identifier: string;
  successRate: number;
  averageDurationMs: number;
}

export interface RecentUsageItem {
  id: string;
  createdAt: string;
  success: boolean;
  promptPreview: string;
  totalTokens: number;
  responseCost: number;
  durationMs: number;
  useWebSearch: boolean;
  hasImage: boolean;
  userId: string;
  userName: string;
  identifier: string;
  modelId: string;
  modelLabel: string;
  provider: string;
  error: string;
}

export interface UserDashboard {
  user: UserProfile;
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  featureMix: FeatureMixItem[];
  recent: RecentUsageItem[];
}

export interface AdminDashboard {
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  providerMix: ProviderMixItem[];
  featureMix: FeatureMixItem[];
  userLeaderboard: UserLeaderboardItem[];
  recent: RecentUsageItem[];
}

export interface UserInspector {
  user: UserProfile;
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  providerMix: ProviderMixItem[];
  recent: RecentUsageItem[];
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  model: string;
  prompt: string;
  useWebSearch?: boolean;
  imageDataUrl?: string;
  imageDetail?: string;
}

export interface ChatResponse {
  ok: boolean;
  model?: string;
  provider?: string;
  durationMs: number;
  usage?: ChatUsage;
  responseCost: number;
  text?: string;
  raw?: unknown;
  error?: string;
}

export interface AgentCapability {
  id: string;
  label: string;
  outcome: string;
}

export interface AgentPlanStep {
  id: string;
  title: string;
  owner: "frontend" | "gateway" | "agent" | "shared";
  detail: string;
}

export interface AgentPlan {
  goal: string;
  summary: string;
  steps: AgentPlanStep[];
}

export type TranslationSegmentType = "heading" | "paragraph" | "list_item" | "table_row";

export type TranslationLayoutBlockKind =
  | "title"
  | "heading"
  | "paragraph"
  | "list"
  | "table"
  | "figure_text"
  | "formula"
  | "figure"
  | "barcode"
  | "header"
  | "footer"
  | "other";

export type TranslationLayoutFontScale = "xs" | "sm" | "md" | "lg" | "xl";
export type TranslationLayoutTextAlign = "left" | "center" | "right";
export type TranslationLayoutRotation = 0 | 90 | 180 | 270;
export type TranslationLayoutBox = [number, number, number, number];

export interface TranslationLayoutStyle {
  bold?: boolean;
  italic?: boolean;
  fontScale?: TranslationLayoutFontScale;
  align?: TranslationLayoutTextAlign;
}

export interface TranslationLayoutTableCell {
  /** Stable identifier shared by every cell that belongs to the same table. */
  tableId: string;
  /** Zero-based logical row index. */
  rowIndex: number;
  /** Zero-based logical column index. */
  columnIndex: number;
  rowSpan?: number;
  columnSpan?: number;
}

export interface TranslationLayoutBlock {
  id: string;
  kind: TranslationLayoutBlockKind;
  text: string;
  /** [ymin, xmin, ymax, xmax], normalized to the 0-1000 page coordinate space. */
  box2d: TranslationLayoutBox;
  rotation: TranslationLayoutRotation;
  readingOrder: number;
  translate: boolean;
  style?: TranslationLayoutStyle;
  tableCell?: TranslationLayoutTableCell;
  segmentId?: string;
}

export interface TranslationLayoutPage {
  pageNumber: number;
  width: 1000;
  height: 1000;
  blocks: TranslationLayoutBlock[];
}

export interface TranslationLayoutDocument {
  version: 1;
  docId?: string;
  filename?: string;
  source: "gemini_layout" | "fallback";
  pages: TranslationLayoutPage[];
}

export type TranslationLayoutPageBand = "header" | "footer";

export interface TranslationLayoutMediaGroup {
  mediaBlockIds: string[];
  figureTextBlockIds: string[];
  cropBox2d: TranslationLayoutBox;
}

export type TranslationLayoutNormalizationRotation = 0 | 90 | 180 | 270;

export function resolveTranslationLayoutFigureNormalizationRotation(
  blocks: readonly TranslationLayoutBlock[],
): TranslationLayoutNormalizationRotation {
  const figureTextBlocks = blocks.filter(block => block.kind === "figure_text");
  if (figureTextBlocks.length < 3) return 0;
  const translatableLabels = figureTextBlocks.filter(block => block.translate && block.text.trim());
  const orientationBlocks = translatableLabels.length >= 3
    ? translatableLabels
    : figureTextBlocks;

  const counts = new Map<90 | 270, number>([[90, 0], [270, 0]]);
  for (const block of orientationBlocks) {
    if (block.rotation === 90 || block.rotation === 270) {
      counts.set(block.rotation, (counts.get(block.rotation) || 0) + 1);
    }
  }
  const dominant = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  if (dominant && dominant[1] / orientationBlocks.length >= 0.65) {
    return (360 - dominant[0]) as TranslationLayoutNormalizationRotation;
  }

  // A layout provider can return the physical visible-glyph boxes correctly
  // while omitting rotation metadata for an entire sideways patent drawing.
  // Treat a strong page-level majority of tall, narrow text runs as the same
  // clockwise quarter-turn used by the source scan. Comparing only directional
  // boxes avoids rotating ordinary pages that contain a mix of short labels.
  let tall = 0;
  let wide = 0;
  for (const block of orientationBlocks) {
    if (block.rotation !== 0) continue;
    const height = Math.max(1, block.box2d[2] - block.box2d[0]);
    const width = Math.max(1, block.box2d[3] - block.box2d[1]);
    if (height >= width * 1.35) tall += 1;
    if (width >= height * 1.35) wide += 1;
  }
  const directional = tall + wide;
  if (
    tall >= 3
    && directional >= 3
    && tall / directional >= 0.72
    && tall / orientationBlocks.length >= 0.3
  ) {
    return 90;
  }

  return 0;
}

const TRANSLATION_LAYOUT_MEDIA_KINDS = new Set<TranslationLayoutBlockKind>([
  "figure",
  "formula",
  "barcode",
]);

function clampTranslationLayoutCoordinate(value: number): number {
  return Math.max(0, Math.min(1000, Math.round(value)));
}

function unionTranslationLayoutBoxes(boxes: TranslationLayoutBox[]): TranslationLayoutBox {
  return [
    Math.min(...boxes.map(box => box[0])),
    Math.min(...boxes.map(box => box[1])),
    Math.max(...boxes.map(box => box[2])),
    Math.max(...boxes.map(box => box[3])),
  ];
}

function distanceFromTranslationLayoutBlock(
  block: TranslationLayoutBlock,
  candidate: TranslationLayoutBlock,
): number {
  const blockBox = resolveTranslationLayoutVisualBox(block);
  const candidateBox = resolveTranslationLayoutVisualBox(candidate);
  const centerY = (blockBox[0] + blockBox[2]) / 2;
  const centerX = (blockBox[1] + blockBox[3]) / 2;
  const deltaY = Math.max(candidateBox[0] - centerY, 0, centerY - candidateBox[2]);
  const deltaX = Math.max(candidateBox[1] - centerX, 0, centerX - candidateBox[3]);
  return Math.hypot(deltaY, deltaX);
}

export function resolveTranslationLayoutVisualBox(
  block: Pick<TranslationLayoutBlock, "box2d" | "rotation">,
): TranslationLayoutBox {
  const [yMin, xMin, yMax, xMax] = block.box2d;
  const rawHeight = yMax - yMin;
  const rawWidth = xMax - xMin;
  const needsQuarterTurn = (block.rotation === 90 || block.rotation === 270)
    && rawWidth > rawHeight;
  if (!needsQuarterTurn) return [...block.box2d];

  // Gemini reports a 270-degree run as the horizontal pre-rotation box whose
  // x-origin sits one run-width to the right of the visible glyphs. Swapping
  // around the centre moves the cover beside the source label. Preserve its
  // y-origin, shift the narrow visual box left by the reported run width, and
  // then exchange width and height. Keep the older centre-based treatment for
  // 90-degree providers until their coordinate convention is observed.
  if (block.rotation === 270) {
    return [
      clampTranslationLayoutCoordinate(yMin),
      clampTranslationLayoutCoordinate(xMin - rawWidth),
      clampTranslationLayoutCoordinate(yMin + rawWidth),
      clampTranslationLayoutCoordinate(xMin - rawWidth + rawHeight),
    ];
  }

  const centerY = (yMin + yMax) / 2;
  const centerX = (xMin + xMax) / 2;
  return [
    clampTranslationLayoutCoordinate(centerY - rawWidth / 2),
    clampTranslationLayoutCoordinate(centerX - rawHeight / 2),
    clampTranslationLayoutCoordinate(centerY + rawWidth / 2),
    clampTranslationLayoutCoordinate(centerX + rawHeight / 2),
  ];
}

/**
 * Removes OCR fragments that were emitted as tiny standalone figures inside
 * (or immediately beside) the actual enclosing diagram. Keeping those
 * fragments would render and export the same drawing multiple times.
 */
export function resolveTranslationLayoutPrimaryMediaBlocks(
  page: TranslationLayoutPage,
): TranslationLayoutBlock[] {
  const mediaBlocks = page.blocks.filter(block => TRANSLATION_LAYOUT_MEDIA_KINDS.has(block.kind));
  const primaryBlocks = mediaBlocks.filter(candidate => {
    if (candidate.kind !== "figure") return true;
    const candidateBox = resolveTranslationLayoutVisualBox(candidate);
    const candidateArea = Math.max(1, candidateBox[2] - candidateBox[0])
      * Math.max(1, candidateBox[3] - candidateBox[1]);
    const centerY = (candidateBox[0] + candidateBox[2]) / 2;
    const centerX = (candidateBox[1] + candidateBox[3]) / 2;

    return !mediaBlocks.some(container => {
      if (container.id === candidate.id || container.kind !== "figure") return false;
      const containerBox = resolveTranslationLayoutVisualBox(container);
      const containerArea = Math.max(1, containerBox[2] - containerBox[0])
        * Math.max(1, containerBox[3] - containerBox[1]);
      if (containerArea < candidateArea * 12) return false;

      const proximity = 80;
      return centerY >= containerBox[0] - proximity
        && centerY <= containerBox[2] + proximity
        && centerX >= containerBox[1] - proximity
        && centerX <= containerBox[3] + proximity;
    });
  });

  const hasFlowingBodyText = page.blocks.some(block =>
    !TRANSLATION_LAYOUT_MEDIA_KINDS.has(block.kind)
    && block.kind !== "figure_text"
    && block.kind !== "header"
    && block.kind !== "footer"
    && Boolean(block.text.trim())
  );
  if (!hasFlowingBodyText) {
    const pageCarrier = primaryBlocks
      .filter(block => block.kind === "figure")
      .sort((left, right) => {
        const leftBox = resolveTranslationLayoutVisualBox(left);
        const rightBox = resolveTranslationLayoutVisualBox(right);
        const leftArea = Math.max(1, leftBox[2] - leftBox[0]) * Math.max(1, leftBox[3] - leftBox[1]);
        const rightArea = Math.max(1, rightBox[2] - rightBox[0]) * Math.max(1, rightBox[3] - rightBox[1]);
        return rightArea - leftArea;
      })[0];
    // A figure-only page is rendered as one full page-body crop by the media
    // endpoint. Multiple figure detections on that page must therefore share
    // one carrier or the same page is inserted repeatedly in DOCX/PDF.
    if (pageCarrier) return [pageCarrier];
  }

  return primaryBlocks;
}

/**
 * Resolves the complete visual region for a diagram. Layout OCR sometimes
 * returns a figure box around only one portion of a drawing, while its
 * figure_text boxes still cover the remaining labels. Unioning the owning
 * figure with those labels gives the renderer a stable, server-verifiable
 * crop without accepting arbitrary coordinates from the browser.
 */
export function resolveTranslationLayoutMediaGroup(
  page: TranslationLayoutPage,
  blockId: string,
): TranslationLayoutMediaGroup | null {
  const selected = page.blocks.find(block => block.id === blockId);
  if (!selected || !TRANSLATION_LAYOUT_MEDIA_KINDS.has(selected.kind)) return null;

  const mediaBlocks = resolveTranslationLayoutPrimaryMediaBlocks(page);
  const figureTextBlocks = page.blocks.filter(block => block.kind === "figure_text");
  const relatedFigureText = figureTextBlocks.filter(block => {
    const owner = mediaBlocks
      .map(media => ({ media, distance: distanceFromTranslationLayoutBlock(block, media) }))
      .sort((left, right) => left.distance - right.distance)[0]?.media;
    return owner?.id === selected.id;
  });
  const hasFlowingBodyText = page.blocks.some(block =>
    !TRANSLATION_LAYOUT_MEDIA_KINDS.has(block.kind)
    && block.kind !== "figure_text"
    && block.kind !== "header"
    && block.kind !== "footer"
    && Boolean(block.text.trim())
  );
  if (selected.kind === "figure" && !hasFlowingBodyText) {
    const header = resolveTranslationLayoutPageBand(page, "header");
    const footer = resolveTranslationLayoutPageBand(page, "footer");
    return {
      mediaBlockIds: [selected.id],
      figureTextBlockIds: relatedFigureText.map(block => block.id),
      cropBox2d: [header[2], 0, footer[0], 1000],
    };
  }

  const contentBox = unionTranslationLayoutBoxes([
    resolveTranslationLayoutVisualBox(selected),
    ...relatedFigureText.map(block => resolveTranslationLayoutVisualBox(block)),
  ]);
  const contentWidth = contentBox[3] - contentBox[1];
  const contentHeight = contentBox[2] - contentBox[0];
  const paddingRatio = selected.kind === "figure" ? 0.22 : 0.08;
  const paddingX = Math.min(200, Math.max(selected.kind === "figure" ? 40 : 18, contentWidth * paddingRatio));
  const paddingY = Math.min(200, Math.max(selected.kind === "figure" ? 40 : 18, contentHeight * paddingRatio));
  const paddedCropBox: TranslationLayoutBox = [
    clampTranslationLayoutCoordinate(contentBox[0] - paddingY),
    clampTranslationLayoutCoordinate(contentBox[1] - paddingX),
    clampTranslationLayoutCoordinate(contentBox[2] + paddingY),
    clampTranslationLayoutCoordinate(contentBox[3] + paddingX),
  ];
  const unrelatedTextBoxes = page.blocks
    .filter(block =>
      !TRANSLATION_LAYOUT_MEDIA_KINDS.has(block.kind)
      && block.kind !== "figure_text"
      && Boolean(block.text.trim())
    )
    .map(block => resolveTranslationLayoutVisualBox(block));
  const overlapsHorizontally = (box: TranslationLayoutBox) =>
    Math.min(box[3], contentBox[3]) > Math.max(box[1], contentBox[1]);
  const overlapsVertically = (box: TranslationLayoutBox) =>
    Math.min(box[2], contentBox[2]) > Math.max(box[0], contentBox[0]);
  const nearestAbove = unrelatedTextBoxes
    .filter(box => overlapsHorizontally(box) && box[2] <= contentBox[0])
    .reduce((nearest, box) => Math.max(nearest, box[2]), 0);
  const nearestBelow = unrelatedTextBoxes
    .filter(box => overlapsHorizontally(box) && box[0] >= contentBox[2])
    .reduce((nearest, box) => Math.min(nearest, box[0]), 1000);
  const nearestLeft = unrelatedTextBoxes
    .filter(box => overlapsVertically(box) && box[3] <= contentBox[1])
    .reduce((nearest, box) => Math.max(nearest, box[3]), 0);
  const nearestRight = unrelatedTextBoxes
    .filter(box => overlapsVertically(box) && box[1] >= contentBox[3])
    .reduce((nearest, box) => Math.min(nearest, box[1]), 1000);
  const separation = 6;
  const cropBox2d: TranslationLayoutBox = [
    Math.max(paddedCropBox[0], nearestAbove > 0 ? nearestAbove + separation : 0),
    Math.max(paddedCropBox[1], nearestLeft > 0 ? nearestLeft + separation : 0),
    Math.min(paddedCropBox[2], nearestBelow < 1000 ? nearestBelow - separation : 1000),
    Math.min(paddedCropBox[3], nearestRight < 1000 ? nearestRight - separation : 1000),
  ];

  return {
    mediaBlockIds: [selected.id],
    figureTextBlockIds: relatedFigureText.map(block => block.id),
    cropBox2d,
  };
}

export function resolveTranslationLayoutPageBand(
  page: TranslationLayoutPage,
  band: TranslationLayoutPageBand,
): TranslationLayoutBox {
  const bandBlocks = page.blocks.filter(block => block.kind === band);
  if (band === "header") {
    const detectedBottom = bandBlocks.length > 0
      ? Math.max(...bandBlocks.map(block => block.box2d[2])) + 16
      : 110;
    return [0, 0, clampTranslationLayoutCoordinate(Math.max(70, Math.min(190, detectedBottom))), 1000];
  }

  const detectedTop = bandBlocks.length > 0
    ? Math.min(...bandBlocks.map(block => block.box2d[0])) - 16
    : 900;
  return [clampTranslationLayoutCoordinate(Math.max(810, Math.min(940, detectedTop))), 0, 1000, 1000];
}

export interface TranslationSegment {
  id: string;
  order: number;
  type: TranslationSegmentType;
  source: string;
  pageNumber?: number;
  headingLevel?: number;
  listKind?: "ordered" | "unordered" | "chinese_ordered";
  tableRowIndex?: number;
  layoutBlockId?: string;
  layoutKind?: TranslationLayoutBlockKind;
  box2d?: TranslationLayoutBox;
  rotation?: TranslationLayoutRotation;
  layoutStyle?: TranslationLayoutStyle;
}

export interface TranslationSegmentMeta {
  id: string;
  order: number;
  type: TranslationSegmentType;
  source?: string;
  pageNumber?: number;
  headingLevel?: number;
  listKind?: "ordered" | "unordered" | "chinese_ordered";
  tableRowIndex?: number;
  layoutBlockId?: string;
  layoutKind?: TranslationLayoutBlockKind;
  box2d?: TranslationLayoutBox;
  rotation?: TranslationLayoutRotation;
  layoutStyle?: TranslationLayoutStyle;
}

export interface TranslationSegmentEvent {
  id: string;
  order: number;
  target: string;
  batchId: string;
}

export type JsonPatchOperation =
  | { op: "add" | "replace"; path: string; value: unknown }
  | { op: "remove"; path: string };

export interface VfsPatchEvent {
  path: string;
  baseRevision: number;
  revision: number;
  operations: JsonPatchOperation[];
}

function decodeJsonPointerToken(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

export function encodeJsonPointerToken(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function applyJsonPatch<T>(document: T, operations: JsonPatchOperation[]): T {
  const root = structuredClone(document) as any;
  for (const operation of operations) {
    if (!operation.path.startsWith("/")) {
      throw new Error(`Invalid JSON Patch path: ${operation.path}`);
    }
    const tokens = operation.path.slice(1).split("/").map(decodeJsonPointerToken);
    if (tokens.length === 0) throw new Error("Root JSON Patch operations are not supported");
    let parent = root;
    for (const token of tokens.slice(0, -1)) {
      if (parent === null || typeof parent !== "object" || !(token in parent)) {
        throw new Error(`JSON Patch parent does not exist: ${operation.path}`);
      }
      parent = parent[token];
    }
    const key = tokens[tokens.length - 1]!;
    if (parent === null || typeof parent !== "object") {
      throw new Error(`JSON Patch parent is not an object: ${operation.path}`);
    }
    if (operation.op === "remove") {
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else delete parent[key];
    } else if (Array.isArray(parent)) {
      if (key === "-") parent.push(structuredClone(operation.value));
      else if (operation.op === "add") parent.splice(Number(key), 0, structuredClone(operation.value));
      else parent[Number(key)] = structuredClone(operation.value);
    } else {
      parent[key] = structuredClone(operation.value);
    }
  }
  return root as T;
}

export interface TranslationProgressEvent {
  done: number;
  total: number;
  percent: number;
}

export interface TranslationSourceExtractionFailure {
  inputId: string;
  reason: string;
}

export interface TranslationSourceExtractionAudit {
  version: 1;
  docId: string;
  filename: string;
  parseMode: "exact";
  strategy: string;
  status: "passed" | "failed";
  inputObjectCount: number;
  eligibleInputCount: number;
  /** Unique OCR input chains actually started after policy filtering and hash de-duplication. */
  ocrRequestCount?: number;
  /** Total source bytes submitted to those unique OCR input chains before any provider-side encoding. */
  ocrInputBytes?: number;
  /** Eligible objects that reused an already-started OCR result for identical content. */
  deduplicatedInputCount?: number;
  /** Page/object IDs satisfied by deterministic native text extraction. */
  nativeTextInputIds?: string[];
  /** Page/object IDs that required the OCR provider chain. */
  ocrInputIds?: string[];
  /** Provider requests used to preserve page geometry and visual regions. */
  layoutOcrRequestCount?: number;
  /** PDF page IDs submitted for structured layout extraction. */
  layoutInputIds?: string[];
  /** End-to-end structured layout extraction time per PDF page, in milliseconds. */
  layoutInputDurationMs?: Record<string, number>;
  /** End-to-end extraction time per page/object, in milliseconds. */
  inputDurationMs?: Record<string, number>;
  elapsedMs?: number;
  completedInputIds: string[];
  textDetectedInputIds: string[];
  skippedByPolicyInputIds: string[];
  failedInputIds: string[];
  failures: TranslationSourceExtractionFailure[];
  circuitBreakerOpened: boolean;
  primaryStatus?: number;
  fallbackStatus?: number;
  retryable?: boolean;
  sourceCharacterCount: number;
  checkedAt: string;
}

export interface TranslationReconciliationReport {
  version: 1;
  status: "passed" | "failed" | "cancelled";
  phase?: "source_extraction" | "translation";
  sourceSegmentCountKnown?: boolean;
  sourceSegmentCount: number;
  expectedOutputSegmentCount: number;
  plannedSegmentCount: number;
  outputSegmentCount: number;
  sourceSegmentIds: string[];
  expectedOutputSegmentIds: string[];
  outputSegmentIds: string[];
  duplicateSourceSegmentIds: string[];
  duplicateExpectedOutputSegmentIds: string[];
  skippedByScopeSegmentIds: string[];
  missingPlannedSegmentIds: string[];
  unexpectedPlannedSegmentIds: string[];
  duplicatePlannedSegmentIds: string[];
  missingOutputSegmentIds: string[];
  unexpectedOutputSegmentIds: string[];
  duplicateOutputSegmentIds: string[];
  sourceExtractionAudits?: TranslationSourceExtractionAudit[];
  unresolvedExtractionInputIds?: string[];
  skippedByExtractionPolicyInputIds?: string[];
  error?: string;
  checkedAt: string;
}
