import * as assert from "node:assert/strict";
import { test } from "node:test";

import { DocumentsService } from "./documents.service";

test("workspace file center collapses byte-identical logical records and retains every case link", async () => {
  const records = [
    {
      id: "doc_new",
      caseId: "temp_import_1",
      workspaceCaseId: "case_b",
      lawyerId: "lawyer_1",
      filename: "paper.pdf",
      mimeType: "application/pdf",
      storagePath: "/uploads/canonical.pdf",
      sizeBytes: 100,
      uploadedAt: "2026-07-19T02:00:00.000Z",
      contentHash: "same-bytes",
    },
    {
      id: "doc_old",
      caseId: "case_a",
      lawyerId: "lawyer_1",
      filename: "paper.pdf",
      mimeType: "application/pdf",
      storagePath: "/uploads/legacy.pdf",
      sizeBytes: 100,
      uploadedAt: "2026-07-18T02:00:00.000Z",
      contentHash: "same-bytes",
    },
  ];
  const store: any = {
    documents: {
      find: (query: Record<string, unknown>) => ({
        project: () => ({
          limit: () => ({ toArray: async () => [] }),
          sort: () => ({
            limit: () => ({ toArray: async () => query.lawyerId ? records : [] }),
          }),
        }),
      }),
    },
  };
  const service = new DocumentsService(store, {} as any, {} as any);

  const result = await service.listWorkspaceDocuments("lawyer_1");

  assert.equal(result.length, 1);
  assert.equal(result[0]!.id, "doc_new");
  assert.equal(result[0]!.duplicateCount, 2);
  assert.deepEqual(result[0]!.linkedCaseIds, ["case_b", "case_a"]);
});

test("removing a document from a case keeps the logical file as unfiled", async () => {
  let persistedUpdate: any = null;
  const store: any = {
    documents: {
      findOne: async () => ({
        id: "doc_1",
        caseId: "case_1",
        lawyerId: "lawyer_1",
        filename: "paper.pdf",
        storagePath: "/uploads/paper.pdf",
      }),
      updateOne: async (_filter: unknown, update: unknown) => {
        persistedUpdate = update;
        return { modifiedCount: 1 };
      },
    },
  };
  const service = new DocumentsService(store, {} as any, {} as any);

  const result = await service.unlinkDocumentFromCase("case_1", "lawyer_1", "doc_1");

  assert.equal(result.status, "unfiled");
  assert.equal(result.caseId, "unfiled_lawyer_1");
  assert.equal(persistedUpdate.$set.autoArchiveStatus, "unfiled");
  assert.deepEqual(persistedUpdate.$unset, { workspaceCaseId: "" });
});

test("permanent deletion keeps a physical file that is shared by another logical document", async () => {
  let registryUpdate: any = null;
  let deletedDocumentId = "";
  const document = {
    id: "doc_1",
    caseId: "case_1",
    lawyerId: "lawyer_1",
    filename: "paper.pdf",
    storagePath: "/uploads/shared.pdf",
    contentHash: "same-bytes",
    registryId: "registry_1",
  };
  const peer = {
    ...document,
    id: "doc_2",
    caseId: "case_2",
  };
  const store: any = {
    documents: {
      findOne: async (query: any) => typeof query.id === "string" ? document : peer,
      deleteOne: async (query: any) => { deletedDocumentId = query.id; },
    },
    translations: { deleteMany: async () => ({}) },
    oaOpinions: { deleteMany: async () => ({}) },
    documentTextChunks: { deleteMany: async () => ({}) },
    fileRegistry: {
      updateMany: async (_query: unknown, update: unknown) => { registryUpdate = update; },
      deleteMany: async () => { throw new Error("shared registry must not be deleted"); },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch;
  try {
    const service = new DocumentsService(store, {} as any, {} as any);
    const result = await service.deleteDocument("case_1", "lawyer_1", "doc_1");

    assert.equal(result.physicalFileDeleted, false);
    assert.equal(deletedDocumentId, "doc_1");
    assert.equal(registryUpdate.$set.doc_id, "doc_2");
    assert.equal(registryUpdate.$set.storage_path, "/uploads/shared.pdf");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
