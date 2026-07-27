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

function storageCaseId(uri: string | undefined): string | undefined {
  const prefix = "storage://";
  if (!uri?.startsWith(prefix)) return undefined;
  const remainder = uri.slice(prefix.length);
  const slash = remainder.indexOf("/");
  return slash > 0 ? remainder.slice(0, slash) : undefined;
}

export function resolveRequestWorkspaceCaseId(
  uploadedUris: string[],
  activeCaseId?: string | null,
  contextDocument?: ChatContextDocument | null,
): string | undefined {
  const currentUploadCaseId = storageCaseId(uploadedUris.find(Boolean));
  if (currentUploadCaseId) return currentUploadCaseId;
  return activeCaseId || contextDocument?.caseId || undefined;
}
