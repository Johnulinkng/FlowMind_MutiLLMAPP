import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { TranslationLayoutPage } from "@flowmind/contracts";

import {
    DocumentsService,
    extractCompletePdfLayoutPages,
    shouldUseScannedPdfBatch,
} from "./documents.service";

test("scan-heavy PDFs use batched OCR while mixed PDFs keep the hybrid path", () => {
    assert.equal(shouldUseScannedPdfBatch(0, 31, 0.8), true);
    assert.equal(shouldUseScannedPdfBatch(6, 31, 0.8), true);
    assert.equal(shouldUseScannedPdfBatch(7, 31, 0.8), false);
    assert.equal(shouldUseScannedPdfBatch(10, 10, 0.8), false);
});

function layoutPage(pageNumber: number, inputId: string): TranslationLayoutPage {
    return {
        pageNumber,
        width: 1000,
        height: 1000,
        blocks: [{
            id: `${inputId}-block-001`,
            kind: "paragraph",
            text: `page ${pageNumber}`,
            box2d: [10, 10, 100, 900],
            rotation: 0,
            readingOrder: 0,
            translate: true,
        }],
    };
}

test("structured layout extraction fills hybrid PDF page gaps and preserves canonical page order", async () => {
    const calls: string[][] = [];
    const result = await extractCompletePdfLayoutPages(
        ["one.pdf", "two.pdf", "three.pdf"],
        "layout prompt",
        {
            seedPages: [undefined, undefined, layoutPage(99, "page-3")],
            batchSize: 2,
            concurrency: 1,
            extractBatch: async inputs => {
                calls.push(inputs.map(input => input.id));
                if (inputs.length > 1) {
                    return { "page-1": layoutPage(99, "page-1") };
                }
                return { [inputs[0]!.id]: layoutPage(99, inputs[0]!.id) };
            },
        },
    );

    assert.deepEqual(calls, [["page-1", "page-2"], ["page-2"]]);
    assert.equal(result.requestCount, 2);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.completedInputIds, ["page-1", "page-2", "page-3"]);
    assert.deepEqual(result.pages.map(page => page?.pageNumber), [1, 2, 3]);
    assert.deepEqual(result.pages.map(page => page?.blocks[0]?.id), [
        "page-1-block-001",
        "page-2-block-001",
        "page-3-block-001",
    ]);
});

test("structured layout extraction reports a page that remains empty after focused recovery", async () => {
    const result = await extractCompletePdfLayoutPages(
        ["one.pdf"],
        "layout prompt",
        {
            extractBatch: async () => ({}),
        },
    );

    assert.equal(result.requestCount, 2);
    assert.deepEqual(result.completedInputIds, []);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0]?.objectId, "page-1");
    assert.match(result.failures[0]?.reason || "", /Single-page layout recovery returned no blocks/);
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
