import * as assert from "node:assert/strict";
import { test } from "node:test";

import { DocumentsService, shouldUseScannedPdfBatch } from "./documents.service";

test("scan-heavy PDFs use batched OCR while mixed PDFs keep the hybrid path", () => {
    assert.equal(shouldUseScannedPdfBatch(0, 31, 0.8), true);
    assert.equal(shouldUseScannedPdfBatch(6, 31, 0.8), true);
    assert.equal(shouldUseScannedPdfBatch(7, 31, 0.8), false);
    assert.equal(shouldUseScannedPdfBatch(10, 10, 0.8), false);
});

test("exact text polling ignores a failed catalog preview and reports exact processing", async () => {
    let queuedMode = "";
    const store: any = {
        documents: {
            findOne: async () => ({
                id: "doc_1",
                filename: "large.pdf",
                storagePath: "/uploads/large.pdf",
                catalogStatus: "failed",
                catalogError: "catalog OCR timed out",
                parseStatusByMode: { exact: "processing" },
            }),
        },
    };
    const service = new DocumentsService(store, {} as any, {} as any);
    (service as any).readBestAvailableText = async () => ({
        text: "",
        sourceParseMode: "exact",
    });
    (service as any).queueDocumentProcessing = async (_docId: string, mode: string) => {
        queuedMode = mode;
    };

    const payload = await service.getDocumentTextPayload(
        "doc_1",
        "exact",
        { allowCatalogPreview: true },
    );

    assert.equal(payload.ready, false);
    assert.equal(payload.sourceScope, "full");
    assert.equal(payload.parseStatus, "processing");
    assert.equal(queuedMode, "");
});

test("default text polling can still use a completed catalog preview", async () => {
    const store: any = {
        documents: {
            findOne: async () => ({
                id: "doc_1",
                filename: "large.pdf",
                storagePath: "/uploads/large.pdf",
                catalogStatus: "completed",
                parseStatusByMode: { default: "pending" },
            }),
        },
    };
    const service = new DocumentsService(store, {} as any, {} as any);
    (service as any).readBestAvailableText = async () => ({
        text: "",
        sourceParseMode: "default",
    });
    (service as any).readArchivedText = async () => "Catalog preview text";

    const payload = await service.getDocumentTextPayload(
        "doc_1",
        "default",
        { allowCatalogPreview: true },
    );

    assert.equal(payload.ready, true);
    assert.equal(payload.partial, true);
    assert.equal(payload.sourceScope, "catalog");
    assert.equal(payload.text, "Catalog preview text");
});

test("a late catalog OCR failure cannot overwrite a full-text catalog", async () => {
    let updateFilter: any = null;
    let progressWasOverwritten = false;
    const store: any = {
        documents: {
            updateOne: async (filter: unknown) => {
                updateFilter = filter;
                return { matchedCount: 0, modifiedCount: 0 };
            },
        },
    };
    const service = new DocumentsService(store, {} as any, {} as any);
    (service as any).setProcessingProgress = async () => {
        progressWasOverwritten = true;
    };

    await (service as any).setCatalogFailed("doc_1", "late OCR timeout");

    assert.equal(updateFilter.catalogStatus.$ne, "completed");
    assert.equal(updateFilter["extractedMeta.sourceScope"].$ne, "full");
    assert.equal(progressWasOverwritten, false);
});
