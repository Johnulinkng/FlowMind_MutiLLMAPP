import { splitByFences } from "./translation-text";

export interface ParsedPageBreak {
  index: number;
  pageNumber: number | null;
}

export interface ParsedPageBreakText {
  paragraphs: string[];
  breaks: ParsedPageBreak[];
}

const NEW_PAGE_BREAK_RE = /<§§FM_PAGE:(\d+)§§>/gi;
const LEGACY_PAGE_BREAK_RE = /-{2,}\s*FLOWMIND_PAGE_BREAK\s*-{2,}(?:\s*\[Page\s*(\d+)\])?/gi;
const NEW_PAGE_BREAK_STRIP_RE = /<§§FM_PAGE:\d+§§>/gi;
const LEGACY_PAGE_BREAK_STRIP_RE = /-{2,}\s*FLOWMIND_PAGE_BREAK\s*-{2,}(?:\s*\[Page\s*\d+\])?/gi;

export function splitParagraphs(text: string): string[] {
  // Fenced code blocks (```mermaid etc.) may contain blank lines — keep each
  // fence as one atomic paragraph instead of splitting it apart.
  const paragraphs: string[] = [];
  for (const region of splitByFences(text)) {
    if (region.fenced) {
      const fenced = region.text.trim();
      if (fenced) paragraphs.push(fenced);
      continue;
    }
    paragraphs.push(
      ...region.text
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean),
    );
  }
  return paragraphs;
}

function dedupeConsecutivePageBreaks(breaks: ParsedPageBreak[]): ParsedPageBreak[] {
  const result: ParsedPageBreak[] = [];
  let prevPageNumber: number | null | undefined;
  for (const br of breaks) {
    if (br.pageNumber === prevPageNumber) continue;
    result.push(br);
    prevPageNumber = br.pageNumber;
  }
  return result;
}

export function parsePageBreakAnnotatedText(text: string): ParsedPageBreakText {
  if (!text) return { paragraphs: [], breaks: [] };

  const paragraphs: string[] = [];
  const breaks: ParsedPageBreak[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let buffer: string[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    const chunk = buffer.join("\n").trim();
    buffer = [];
    if (!chunk) return;
    paragraphs.push(...splitParagraphs(chunk));
  };

  for (const line of lines) {
    let cursor = 0;
    while (cursor < line.length) {
      NEW_PAGE_BREAK_RE.lastIndex = cursor;
      LEGACY_PAGE_BREAK_RE.lastIndex = cursor;
      const nextNew = NEW_PAGE_BREAK_RE.exec(line);
      const nextLegacy = LEGACY_PAGE_BREAK_RE.exec(line);
      const next =
        !nextNew ? nextLegacy :
        !nextLegacy ? nextNew :
        nextNew.index <= nextLegacy.index ? nextNew : nextLegacy;

      if (!next) break;

      const before = line.slice(cursor, next.index);
      if (before) {
        buffer.push(before);
      }

      flushBuffer();
      const pageRaw = next[1];
      const parsed = pageRaw ? Number.parseInt(pageRaw, 10) : NaN;
      breaks.push({
        index: paragraphs.length,
        pageNumber: Number.isFinite(parsed) ? parsed : null,
      });

      cursor = next.index + next[0].length;
    }

    if (cursor < line.length) {
      buffer.push(line.slice(cursor));
    } else if (cursor === 0) {
      buffer.push(line);
    }
  }

  flushBuffer();
  return { paragraphs, breaks: dedupeConsecutivePageBreaks(breaks) };
}

export function stripPageBreakMarkers(text: string): string {
  if (!text) return "";
  return text
    .replace(NEW_PAGE_BREAK_STRIP_RE, "")
    .replace(LEGACY_PAGE_BREAK_STRIP_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function formatPageBreakLabel(pageNumber: number | null): string {
  return pageNumber == null ? "分页" : `第 ${pageNumber} 页`;
}

export function derivePageBreaksFromSegments(segments: ReadonlyArray<{ pageNumber?: number | null }>): ParsedPageBreak[] {
  const breaks: ParsedPageBreak[] = [];
  for (let index = 0; index < segments.length; index++) {
    const pageNumber = segments[index]?.pageNumber;
    if (pageNumber == null) continue;
    breaks.push({ index, pageNumber });
  }
  return dedupeConsecutivePageBreaks(breaks);
}
