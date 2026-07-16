export const DOCUMENT_PREVIEW_CHAR_LIMIT = 24_000;

export function boundDocumentPreview(
  text: string,
  limit = DOCUMENT_PREVIEW_CHAR_LIMIT,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit).trimEnd()}\n\n—— 快速预览到此为止，请打开原文件查看完整内容。`,
    truncated: true,
  };
}
