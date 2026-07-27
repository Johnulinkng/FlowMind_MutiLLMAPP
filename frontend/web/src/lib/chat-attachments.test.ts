import assert from "node:assert/strict";
import test from "node:test";
import { resolveRequestAttachmentUris, resolveRequestWorkspaceCaseId } from "./chat-attachments";

test("uses the explicitly previewed historical document when no new upload exists", () => {
  assert.deepEqual(
    resolveRequestAttachmentUris([], {
      caseId: "case_patent",
      docId: "doc_scanned",
      filename: "patent.pdf",
    }),
    ["storage://case_patent/doc_scanned"],
  );
});

test("current uploads take precedence over a previewed historical document", () => {
  assert.deepEqual(
    resolveRequestAttachmentUris(
      ["storage://case_current/doc_current"],
      {
        caseId: "case_history",
        docId: "doc_history",
        filename: "history.pdf",
      },
    ),
    ["storage://case_current/doc_current"],
  );
});

test("historical storage ownership does not move the task out of the active workspace", () => {
  assert.equal(
    resolveRequestWorkspaceCaseId(
      [],
      "case_workspace",
      {
        caseId: "case_original_storage_owner",
        docId: "doc_history",
        filename: "history.pdf",
      },
    ),
    "case_workspace",
  );
});

test("a newly uploaded document owns its new request workspace", () => {
  assert.equal(
    resolveRequestWorkspaceCaseId(
      ["storage://case_upload/doc_upload"],
      "case_previous",
      null,
    ),
    "case_upload",
  );
});
