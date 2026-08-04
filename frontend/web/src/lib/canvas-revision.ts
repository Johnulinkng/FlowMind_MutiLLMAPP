export type CanvasParagraphMode = "oa" | "translation";

export interface CanvasParagraphContext {
  mode: CanvasParagraphMode;
  documentId: string;
  documentTitle: string;
  paragraphIndex: number;
  paragraphText: string;
  sourceText?: string;
}

export interface CanvasParagraphRevisionEvent {
  revisedText: string;
  rationale: string;
  /** Stable target echoed by the backend so reconnects do not lose the paragraph binding. */
  context?: CanvasParagraphContext;
}

export interface PendingCanvasParagraphRevision extends CanvasParagraphRevisionEvent {
  context: CanvasParagraphContext;
}

export function normalizeCanvasParagraphContext(value: unknown): CanvasParagraphContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Partial<CanvasParagraphContext>;
  if (candidate.mode !== "oa" && candidate.mode !== "translation") return null;
  if (typeof candidate.documentId !== "string" || !candidate.documentId.trim()) return null;
  if (typeof candidate.documentTitle !== "string" || !candidate.documentTitle.trim()) return null;
  if (!Number.isInteger(candidate.paragraphIndex) || Number(candidate.paragraphIndex) < 0) return null;
  if (typeof candidate.paragraphText !== "string" || !candidate.paragraphText.trim()) return null;
  return {
    mode: candidate.mode,
    documentId: candidate.documentId,
    documentTitle: candidate.documentTitle,
    paragraphIndex: Number(candidate.paragraphIndex),
    paragraphText: candidate.paragraphText,
    ...(typeof candidate.sourceText === "string" && candidate.sourceText.trim()
      ? { sourceText: candidate.sourceText }
      : {}),
  };
}

export function isSameCanvasParagraph(
  left: CanvasParagraphContext | null | undefined,
  right: CanvasParagraphContext | null | undefined,
): boolean {
  return Boolean(
    left
    && right
    && left.mode === right.mode
    && left.documentId === right.documentId
    && left.paragraphIndex === right.paragraphIndex
  );
}

export function buildCanvasParagraphRevisionQuery(
  context: CanvasParagraphContext,
  instruction: string,
  attachmentContext = "",
): string {
  return [
    "Latest user request:",
    instruction.trim(),
    "",
    "[Canvas paragraph revision context]",
    JSON.stringify({
      mode: context.mode,
      documentId: context.documentId,
      documentTitle: context.documentTitle,
      paragraphIndex: context.paragraphIndex,
      paragraphText: context.paragraphText,
      sourceText: context.sourceText || null,
    }),
    attachmentContext.trim(),
  ].filter(Boolean).join("\n");
}
