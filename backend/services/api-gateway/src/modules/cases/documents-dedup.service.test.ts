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
