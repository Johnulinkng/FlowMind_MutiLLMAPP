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
}

export interface PendingCanvasParagraphRevision extends CanvasParagraphRevisionEvent {
  context: CanvasParagraphContext;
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
