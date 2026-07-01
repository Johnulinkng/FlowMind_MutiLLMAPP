export type CanvasContent = {
  intent: string;
  draft: string;
  title?: string;
  translationDocId?: string;
  sourceDocText?: string;
  vfsFiles?: Record<string, string>;
  segments?: { id: string; order: number; type: "heading" | "paragraph" | "list_item" | "table_row"; source?: string; pageNumber?: number | null }[];
  draftSegments?: Record<string, { id: string; order: number; target: string; batchId: string }>;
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
  };
};
