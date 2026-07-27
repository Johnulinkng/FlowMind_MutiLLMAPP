import assert from "node:assert/strict";
import test from "node:test";
import { resolveRequestAttachmentUris } from "./chat-attachments";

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
