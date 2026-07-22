export type CanvasContent = {
  intent?: string;
  draft?: string;
  title?: string;
  translationDocId?: string;
  sourceDocText?: string;
  vfsFiles?: Record<string, string>;
  segments?: { id: string; order: number; type: "heading" | "paragraph" | "list_item" | "table_row"; source?: string; pageNumber?: number | null }[];
  draftSegments?: Record<string, any>;
  lazyVfsEncoded?: string;
  lazyVfsRef?: string;
  lazyFallbackDraft?: string;
  lazyDocId?: string | null;
};

export type ChatMsg = {
  id: string;
  role: "user" | "assistant";
  text: string;
  files?: string[];
  storageUris?: string[];
  persistedMessageId?: string;
  canvasContent?: CanvasContent;
  metadata?: {
    processingEvents?: any[];
    toolEvents?: any[];
    canvasContext?: CanvasParagraphContext;
  };
};
import type { CanvasParagraphContext } from "@/lib/canvas-revision";
