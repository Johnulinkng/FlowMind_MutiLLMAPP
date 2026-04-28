export interface ParsedPageBreak {
  index: number;
  pageNumber: number | null;
}

export interface ParsedPageBreakText {
  paragraphs: string[];
  breaks: ParsedPageBreak[];
}

const FLOWMIND_PAGE_BREAK_RE = /^\s*-{2,}\s*FLOWMIND_PAGE_BREAK\s*-{2,}(?:\s*\[Page\s*(\d+)\])?\s*$/i;

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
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
    const match = line.match(FLOWMIND_PAGE_BREAK_RE);
    if (match) {
      flushBuffer();
      const parsed = match[1] ? Number.parseInt(match[1], 10) : NaN;
      breaks.push({
        index: paragraphs.length,
        pageNumber: Number.isFinite(parsed) ? parsed : null,
      });
      continue;
    }
    buffer.push(line);
  }

  flushBuffer();
  return { paragraphs, breaks };
}
