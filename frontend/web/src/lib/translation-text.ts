/**
 * Translation canvas text cleanup helpers.
 *
 * The LLM sometimes wraps its whole output in a ```markdown fence, prefixes
 * stray "markdown" keywords, or echoes line numbers. Historically we stripped
 * those with greedy regexes, which also destroyed REAL fenced code blocks in
 * the content (e.g. ```mermaid diagrams lost their fences and rendered as
 * plain text). Everything here is fence-aware: wrapper shells are removed only
 * when they demonstrably wrap the entire text, and per-line cleanups never
 * touch the inside of fenced blocks.
 */

export type FenceRegion = { text: string; fenced: boolean };

export type TranslationCheckpointSegment = {
  id: string;
  order: number;
  type: "heading" | "paragraph" | "list_item" | "table_row";
  source?: string;
  pageNumber?: number | null;
  headingLevel?: number;
  layoutBlockId?: string;
};

const LEGACY_OCR_WRAPPER_LABELS = new Set([
  "提取正文",
  "正文提取",
  "识别正文",
  "文字提取",
  "extract body text",
  "extracted body text",
  "extracted text",
  "ocr result",
  "ocr text",
]);

/** Fence languages that indicate an LLM output wrapper rather than real content. */
const WRAPPER_FENCE_LANGS = new Set(["", "markdown", "md", "text", "txt", "json"]);

/**
 * Split text into alternating plain / fenced regions at line granularity.
 * An unterminated fence swallows the rest of the text (streaming-safe: a
 * half-arrived code block is treated as fenced rather than mangled).
 */
export function splitByFences(text: string): FenceRegion[] {
  const regions: FenceRegion[] = [];
  const lines = text.split("\n");
  let plainBuf: string[] = [];
  let fenceBuf: string[] = [];
  let fenceChar: "`" | "~" | null = null;

  const flushPlain = () => {
    if (plainBuf.length > 0) {
      regions.push({ text: plainBuf.join("\n"), fenced: false });
      plainBuf = [];
    }
  };

  for (const line of lines) {
    if (fenceChar === null) {
      const open = line.match(/^\s*(```+|~~~+)/);
      if (open) {
        flushPlain();
        fenceChar = open[1]!.startsWith("`") ? "`" : "~";
        fenceBuf = [line];
      } else {
        plainBuf.push(line);
      }
      continue;
    }

    fenceBuf.push(line);
    const close = line.match(/^\s*(```+|~~~+)\s*$/);
    if (close && (close[1]!.startsWith("`") ? "`" : "~") === fenceChar) {
      regions.push({ text: fenceBuf.join("\n"), fenced: true });
      fenceBuf = [];
      fenceChar = null;
    }
  }

  if (fenceChar !== null && fenceBuf.length > 0) {
    regions.push({ text: fenceBuf.join("\n"), fenced: true });
  }
  flushPlain();
  return regions;
}

/** Apply a transform to non-fenced regions only, leaving code blocks intact. */
export function mapOutsideFences(text: string, fn: (plain: string) => string): string {
  return splitByFences(text)
    .map((region) => (region.fenced ? region.text : fn(region.text)))
    .join("\n");
}

/**
 * Remove a code fence ONLY when it is an output wrapper around the entire
 * text: opening fence with a wrapper language tag (```/```markdown/...),
 * closing fence as the very last line, and balanced fences in between.
 * Real content blocks like ```mermaid are never stripped.
 */
export function stripWrapperCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```") && !trimmed.startsWith("~~~")) return trimmed;

  const lines = trimmed.split("\n");
  if (lines.length < 2) return trimmed;

  const open = lines[0]!.trim().match(/^(```+|~~~+)\s*([A-Za-z0-9_-]*)\s*$/);
  if (!open) return trimmed;
  if (!WRAPPER_FENCE_LANGS.has((open[2] || "").toLowerCase())) return trimmed;

  const closeMarker = open[1]!.startsWith("`") ? /^```+$/ : /^~~~+$/;
  if (!closeMarker.test(lines[lines.length - 1]!.trim())) return trimmed;

  const interior = lines.slice(1, -1);
  const interiorFenceCount = interior.filter((line) => /^\s*(```|~~~)/.test(line)).length;
  // Odd interior fence count means the outer fence pairs with an inner one —
  // the "wrapper" is actually part of the content.
  if (interiorFenceCount % 2 !== 0) return trimmed;

  return interior.join("\n").trim();
}

/**
 * Collapse blank lines inside list runs so paragraph chunking stays aligned
 * between source and translation. Never touches fenced code blocks.
 */
export function normalizeSpacing(text: string): string {
  if (!text) return "";
  const normalized = text.replace(/\r\n/g, "\n");
  return mapOutsideFences(normalized, (plain) =>
    plain
      // Markdown bullet lists (*, -, +)
      .replace(/^([ \t]*[-*+]\s+[^\n]+)\n+(?=[ \t]*[-*+]\s+)/gm, "$1\n")
      // Numbered lists (1. )
      .replace(/^([ \t]*\d+\.\s+[^\n]+)\n+(?=[ \t]*\d+\.\s+)/gm, "$1\n")
      // Chinese numbered lists (一、 / （一）)
      .replace(/^([ \t]*[一二三四五六七八九十]+\s*[、）\.]\s+[^\n]+)\n+(?=[ \t]*[一二三四五六七八九十]+\s*[、）\.]\s+)/gm, "$1\n"),
  );
}

/**
 * Strip echoed line numbers like "12: text" / "12 | text". Requires an
 * explicit separator (colon or pipe) so legitimate text that starts with a
 * number ("2024 Annual Report") survives. Plain-text regions only.
 */
function stripEchoedLineNumbers(text: string): string {
  return mapOutsideFences(text, (plain) => plain.replace(/^[ \t]*\d+[ \t]*[:|][ \t]+(.*)$/gm, "$1"));
}

function wrapBareMermaid(text: string): string {
  const trimmed = text.trim();
  const keyword = trimmed.match(/^mermaid\s*\n([\s\S]+)$/i);
  const body = keyword?.[1]?.trim() ?? trimmed;
  const startsLikeDiagram = /^\s*(?:graph|flowchart)\s+(?:TD|TB|BT|LR|RL)\b/i.test(body)
    || /^\s*(?:sequenceDiagram|classDiagram|stateDiagram|gantt|pie|erDiagram)\b/i.test(body);
  const hasDiagramSyntax = /(?:-->|==>|-.->|subgraph\b|\[[^\]]+\]|style\s+[A-Za-z0-9_])/i.test(body);

  if (!startsLikeDiagram || !hasDiagramSyntax) return text;
  return `\`\`\`mermaid\n${body}\n\`\`\``;
}

function wrapBareMermaidParagraphs(text: string): string {
  return splitByFences(text)
    .map((region) => {
      if (region.fenced) return region.text;
      return region.text
        .split(/(\n{2,})/)
        .map((part) => (part.trim() ? wrapBareMermaid(part) : part))
        .join("");
    })
    .join("\n");
}

export function healSplitWords(text: string): string {
  if (!text) return "";
  let t = text;
  // Heal language fences like ```markdow\nn, ```mermai\nd, ```tex\nt
  t = t.replace(/(```+|~~~+)\s*markdow\s*n/gi, "$1markdown");
  t = t.replace(/(```+|~~~+)\s*mermai\s*d/gi, "$1mermaid");
  t = t.replace(/(```+|~~~+)\s*tex\s*t/gi, "$1text");
  
  // Heal HTML align attribute like alig\nn="center" or alig\nn
  t = t.replace(/\balig\s*n\b/gi, "align");
  return t;
}

/** Clean a translation draft / segment for rendering and export. */
export function cleanTranslationText(text: string): string {
  if (!text) return "";
  let cleaned = stripWrapperCodeFence(text.trim());

  // Heal any splits in translated text
  cleaned = healSplitWords(cleaned);

  // Leading "markdown"/"md" keyword left behind by the model
  cleaned = cleaned.replace(/^(?:markdown|md)\s+/i, "");

  // Single-backtick wrap around the entire string
  if (
    cleaned.length >= 2 &&
    cleaned.startsWith("`") &&
    cleaned.endsWith("`") &&
    !cleaned.startsWith("```") &&
    !cleaned.slice(1, -1).includes("`")
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  cleaned = wrapBareMermaidParagraphs(cleaned);

  return normalizeSpacing(stripEchoedLineNumbers(cleaned));
}

/**
 * Older translation checkpoints stored the Markdown heading marker inside the
 * segment text. The segment type already carries that structure, so keeping
 * the marker would make ReactMarkdown render every OCR line as a giant H1.
 */
export function normalizeTranslationSegmentText(
  text: string,
  type: "heading" | "paragraph" | "list_item" | "table_row",
): string {
  const cleaned = cleanTranslationText(text);
  if (type !== "heading") return cleaned;

  const trimmed = cleaned.trimStart();
  let markerLength = 0;
  while (markerLength < trimmed.length && markerLength < 6 && trimmed[markerLength] === "#") {
    markerLength += 1;
  }
  if (markerLength === 0 || markerLength >= trimmed.length || trimmed[markerLength]!.trim() !== "") {
    return cleaned;
  }

  let contentStart = markerLength;
  while (contentStart < trimmed.length && !trimmed[contentStart]!.trim()) {
    contentStart += 1;
  }
  return trimmed.slice(contentStart);
}

function normalizedOcrWrapperLabel(value: string): string {
  return value
    .trim()
    .replace(/^#{1,6}\s*/, "")
    .replace(/^[*_`]+|[*_`:：]+$/g, "")
    .trim()
    .toLocaleLowerCase();
}

type TrailingOrderedHeading = {
  body: string;
  heading: string;
  ordinal: string;
};

function splitTrailingOrderedHeading(value: string, expectedOrdinal?: string): TrailingOrderedHeading | null {
  const matches = Array.from(value.matchAll(/(?:^|\s)(\d{1,3})[.)、]\s+/g));
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index]!;
    const ordinal = match[1]!;
    if (expectedOrdinal && ordinal !== expectedOrdinal) continue;
    const leadingWhitespaceLength = match[0].length - match[0].trimStart().length;
    const markerOffset = (match.index ?? 0) + leadingWhitespaceLength;
    const heading = value.slice(markerOffset).trim();
    const label = heading.slice(match[0].trimStart().length).trim();
    if (!label || Array.from(label).length > 96 || /\n/.test(label)) continue;
    return {
      body: value.slice(0, markerOffset).trim(),
      heading,
      ordinal,
    };
  }
  return null;
}

function inferLegacyOutlineHeadingLevel(value: string): number | undefined {
  const visible = value
    .trim()
    .replace(/^\*{1,2}|\*{1,2}$/g, "")
    .trim();
  if (Array.from(visible).length > 48 || /[.!?\u3002\uff01\uff1f;\uff1b:\uff1a]\s*$/.test(visible)) {
    return undefined;
  }
  if (/^(?:[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u3007\u96f6\u4e24]+[\u3001.\uff0e]|[IVXLCDM]+[\u3001.\uff0e])\s*\S/i.test(visible)) {
    return 2;
  }
  if (/^[\uff08(](?:[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u3007\u96f6\u4e24]+|[IVXLCDM]+)[\uff09)]\s*\S/i.test(visible)) {
    return 3;
  }
  return undefined;
}

function legacyVisualLength(value: string): number {
  return Array.from(value.replace(/\s+/g, "")).length;
}

function legacyLineSeparator(left: string, right: string): string {
  const leftTail = left.trimEnd().slice(-1);
  const rightHead = right.trimStart().slice(0, 1);
  if (/[\u3400-\u9fff]/.test(leftTail) && /[\u3400-\u9fff]/.test(rightHead)) return "";
  return " ";
}

function legacyEndsWithStrongContinuation(value: string): boolean {
  const trimmed = value.trimEnd();
  if (/(?:\u5408\u5e76|\u541e\u5e76|\u517c\u5e76)$/u.test(trimmed)) return false;
  return /(?:\u5305\u62ec\u4f46\u4e0d|\u4ee5\u53ca|\u6216\u8005|\u5e76\u4e14|\u5176\u4e2d|\u90ae\u7bb1|\u7535\u5b50\u90ae\u7bb1|\u7f51\u5740|\u7f51\u7ad9|\u8d26\u53f7|\u5730\u5740|[\u5e76\u4ee5\u65e0\u4e0d\u53ca\u6216\u4e0e\u4e3a\u7684\u5730\u5f97\u5bf9\u5411\u7531\u5728\u5c06\u53ef\u987b\u9700\u82e5\u5982\u4e8e])$/u.test(trimmed)
    || /(?:\b(?:and|or|the|of|to|for|with|by|as|in|on|at|from|into|including)|e-?mail|website|address)$/i.test(trimmed);
}

function legacyIsLabelledValueLine(value: string): boolean {
  if (legacyVisualLength(value) > 80) return false;
  const offsets = [value.indexOf(":"), value.indexOf("\uff1a")].filter(offset => offset >= 0);
  if (offsets.length === 0) return false;
  const firstColon = Math.min(...offsets);
  return firstColon > 0
    && legacyVisualLength(value.slice(0, firstColon)) <= 12
    && value.slice(firstColon + 1).trim().length > 0;
}

function isLegacyWrappedParagraphContinuation(
  previous: TranslationCheckpointSegment | undefined,
  current: TranslationCheckpointSegment,
): boolean {
  if (previous?.type !== "paragraph" || current.type !== "paragraph") return false;
  const previousSource = String(previous.source || "").trim();
  const currentSource = String(current.source || "").trim();
  const previousPage = previous.pageNumber ?? null;
  const currentPage = current.pageNumber ?? null;
  const samePage = previousPage === currentPage;
  const adjacentPage = typeof previousPage === "number"
    && typeof currentPage === "number"
    && currentPage === previousPage + 1;
  const strongContinuation = legacyEndsWithStrongContinuation(previousSource);
  const currentCompactStandalone = legacyVisualLength(currentSource) <= 24
    && !/[.!?\u3002\uff01\uff1f;\uff1b]\s*$/.test(currentSource)
    && !/[,\uff0c\u3001]\s*$/.test(currentSource);
  const labelledContinuation = /\u5305\u62ec\u4f46\u4e0d$/u.test(previousSource);
  const addressContinuation = /(?:\u90ae\u7bb1|\u7535\u5b50\u90ae\u7bb1|e-?mail|\u7f51\u5740|\u7f51\u7ad9|website|address)$/i.test(previousSource)
    && /[@/:._-]/.test(currentSource);

  return (samePage || (adjacentPage && strongContinuation))
    && legacyVisualLength(previousSource) >= 24
    && !/[.!?\u3002\uff01\uff1f;\uff1b:\uff1a]\s*$/.test(previousSource)
    && !/^(?:```|~~~)/.test(previousSource)
    && !/^(?:```|~~~)/.test(currentSource)
    && (!legacyIsLabelledValueLine(currentSource) || labelledContinuation)
    && (!currentCompactStandalone || /[:\uff1a]\s*$/.test(currentSource) || strongContinuation || addressContinuation);
}

/**
 * Historical canvases replay persisted VFS checkpoints without re-running the
 * backend segmenter. Normalize known transport artifacts and high-confidence
 * visual wraps so old documents benefit from current rendering without
 * mutating their stored source or their reconciliation report.
 */
export function normalizeLegacyTranslationCheckpoint<T extends TranslationCheckpointSegment>(
  sourceSegments: T[],
  draftSegments?: Record<string, any>,
): { sourceSegments: T[]; draftSegments?: Record<string, any> } {
  const sorted = [...sourceSegments].sort((left, right) => left.order - right.order);
  const nextDraftSegments = draftSegments ? { ...draftSegments } : undefined;
  const cleaned: T[] = [];

  for (let index = 0; index < sorted.length; index += 1) {
    const rawSegment = sorted[index]!;
    const inferredHeadingLevel = rawSegment.type === "paragraph"
      ? inferLegacyOutlineHeadingLevel(String(rawSegment.source || ""))
      : undefined;
    // Old checkpoints keep their original segment ids and translated text;
    // only restore structural metadata that the previous segmenter omitted.
    const segment = inferredHeadingLevel
      ? { ...rawSegment, type: "heading" as const, headingLevel: inferredHeadingLevel }
      : rawSegment;
    const source = String(segment.source || "").trim();
    const lastKept = cleaned[cleaned.length - 1];
    const startsNewPage = !lastKept || (segment.pageNumber ?? null) !== (lastKept.pageNumber ?? null);
    const isLegacyPageMarker = /^\[VISION_PAGE:\d+\]$/i.test(source);
    const isWrapperHeading = startsNewPage && LEGACY_OCR_WRAPPER_LABELS.has(normalizedOcrWrapperLabel(source));

    if (isLegacyPageMarker || isWrapperHeading) {
      if (nextDraftSegments) delete nextDraftSegments[segment.id];
      continue;
    }

    const previous = cleaned[cleaned.length - 1];
    if (isLegacyWrappedParagraphContinuation(previous, segment)) {
      previous!.source = `${String(previous!.source || "").trimEnd()}${legacyLineSeparator(String(previous!.source || ""), source)}${source}`;
      if (nextDraftSegments) {
        const previousDraft = nextDraftSegments[previous!.id];
        const continuationDraft = nextDraftSegments[segment.id];
        if (previousDraft && continuationDraft) {
          const previousTarget = String(previousDraft.target || "").trimEnd();
          const continuationTarget = String(continuationDraft.target || "").trimStart();
          nextDraftSegments[previous!.id] = {
            ...previousDraft,
            target: `${previousTarget}${legacyLineSeparator(previousTarget, continuationTarget)}${continuationTarget}`,
          };
        }
        delete nextDraftSegments[segment.id];
      }
      continue;
    }
    const next = sorted[index + 1];
    const sourceBoundary = segment.type === "paragraph"
      && next?.type === "list_item"
      && (segment.pageNumber ?? null) === (next.pageNumber ?? null)
      ? splitTrailingOrderedHeading(source)
      : null;
    const currentDraft = nextDraftSegments?.[segment.id];
    const targetBoundary = sourceBoundary && typeof currentDraft?.target === "string"
      ? splitTrailingOrderedHeading(String(currentDraft.target), sourceBoundary.ordinal)
      : null;
    const canSplitBoundary = Boolean(
      sourceBoundary
      && (!sourceBoundary.body || previous?.type === "list_item")
      && (!currentDraft || targetBoundary),
    );

    if (sourceBoundary && canSplitBoundary) {
      if (sourceBoundary.body && previous?.type === "list_item") {
        previous.source = `${String(previous.source || "").trimEnd()} ${sourceBoundary.body}`;
        if (nextDraftSegments) {
          const previousDraft = nextDraftSegments[previous.id];
          if (previousDraft && targetBoundary?.body) {
            nextDraftSegments[previous.id] = {
              ...previousDraft,
              target: `${String(previousDraft.target || "").trimEnd()} ${targetBoundary.body}`.trim(),
            };
          }
        }
      }
      if (nextDraftSegments?.[segment.id] && targetBoundary) {
        nextDraftSegments[segment.id] = {
          ...nextDraftSegments[segment.id],
          target: targetBoundary.heading,
        };
      }
      cleaned.push({
        ...segment,
        source: sourceBoundary.heading,
        type: "heading",
        headingLevel: 2,
      });
      continue;
    }

    const isWrappedListContinuation = previous?.type === "list_item"
      && segment.type === "paragraph"
      && (previous.pageNumber ?? null) === (segment.pageNumber ?? null)
      && !/[.!?。！？；;]\s*$/.test(String(previous.source || ""));

    if (isWrappedListContinuation) {
      previous.source = `${String(previous.source || "").trimEnd()} ${source}`;
      if (nextDraftSegments) {
        const previousDraft = nextDraftSegments[previous.id];
        const continuationDraft = nextDraftSegments[segment.id];
        if (previousDraft && continuationDraft) {
          nextDraftSegments[previous.id] = {
            ...previousDraft,
            target: `${String(previousDraft.target || "").trimEnd()} ${String(continuationDraft.target || "").trimStart()}`.trim(),
          };
        }
        delete nextDraftSegments[segment.id];
      }
      continue;
    }

    cleaned.push({ ...segment });
  }

  const reordered = cleaned.map((segment, order) => {
    if (nextDraftSegments?.[segment.id]) {
      nextDraftSegments[segment.id] = { ...nextDraftSegments[segment.id], order };
    }
    return { ...segment, order };
  });
  return { sourceSegments: reordered, draftSegments: nextDraftSegments };
}

/**
 * Layout-backed checkpoints already have a one-to-one segment-to-visual-block
 * contract. Legacy wrap healing must never merge those segments, otherwise a
 * translated claim can be displayed against the preceding source hotspot.
 */
export function prepareTranslationCheckpointForCanvas<T extends TranslationCheckpointSegment>(
  sourceSegments: T[],
  draftSegments?: Record<string, any>,
): { sourceSegments: T[]; draftSegments?: Record<string, any> } {
  if (sourceSegments.some(segment => Boolean(segment.layoutBlockId))) {
    return {
      sourceSegments: [...sourceSegments].sort((left, right) => left.order - right.order),
      draftSegments: draftSegments ? { ...draftSegments } : undefined,
    };
  }
  return normalizeLegacyTranslationCheckpoint(sourceSegments, draftSegments);
}
