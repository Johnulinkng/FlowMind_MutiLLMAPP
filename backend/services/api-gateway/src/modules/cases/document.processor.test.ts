import { strict as assert } from "node:assert";
import { test } from "node:test";

import { DocumentProcessor, type ProcessDocumentJob } from "./document.processor";

const catalogJob: ProcessDocumentJob = {
    docId: "doc_test",
    caseId: "case_test",
    storagePath: "/tmp/test.txt",
    filename: "test.txt",
    docType: "document",
    parseMode: "default",
};

test("catalog lock contention retries instead of completing a skipped job", async () => {
    const processor = Object.create(DocumentProcessor.prototype) as DocumentProcessor;
    let processed = false;
    (processor as any).connection = {
        set: async () => null,
    };
    (processor as any).documentsService = {
        processDocumentCatalog: async () => { processed = true; },
    };

    await assert.rejects(
        (processor as any).handleCatalogJob(catalogJob, "catalog_test"),
        /Catalog lock already held/,
    );
    assert.equal(processed, false);
});
