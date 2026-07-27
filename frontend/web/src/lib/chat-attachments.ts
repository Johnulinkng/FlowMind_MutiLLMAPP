export type ChatContextDocument = {
  caseId: string;
  docId: string;
  filename: string;
};

export function resolveRequestAttachmentUris(
  uploadedUris: string[],
  contextDocument?: ChatContextDocument | null,
): string[] {
  const currentUploads = uploadedUris.filter(Boolean);
  if (currentUploads.length > 0) return currentUploads;
  if (!contextDocument?.caseId || !contextDocument.docId) return [];
  return [`storage://${contextDocument.caseId}/${contextDocument.docId}`];
}
