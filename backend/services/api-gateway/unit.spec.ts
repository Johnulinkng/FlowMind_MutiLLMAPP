/**
 * Unit Tests — FlowMind API Gateway Core Modules
 *
 * Tests pure service logic with in-memory mocks (no MongoDB, no network):
 *   1. TermsService: addTerm, listTerms, tenant isolation, importDictionary
 *   2. splitIntoSegments logic (via translate_document tool)
 */

import test = require("node:test");
import assert = require("node:assert");
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import sharp = require("sharp");

test("document deletion accepts only the signed-in user's unfiled collection", async () => {
    const { isUserOwnedUnfiledCollection } = await import("./src/modules/cases/document-case-scope");
    assert.equal(isUserOwnedUnfiledCollection("unfiled_user_1", "user_1"), true);
    assert.equal(isUserOwnedUnfiledCollection("unfiled_user_2", "user_1"), false);
    assert.equal(isUserOwnedUnfiledCollection("case_1", "user_1"), false);
});

// ─── Mock StoreService ────────────────────────────────────────────────────────
function makeMockStore() {
    const mem: any[] = [];
    return {
        terms: {
            find: (query: any) => ({
                limit: (_n: number) => ({
                    toArray: async () => mem.filter(t =>
                        t.orgId === query.orgId &&
                        (query.userId === undefined || t.userId === query.userId) &&
                        (query.zh === undefined || t.zh === query.zh) &&
                        (query.en === undefined || t.en === query.en)
                    )
                })
            }),
            insertOne: async (doc: any) => { mem.push(doc); return { insertedId: doc.id }; },
            insertMany: async (docs: any[]) => { mem.push(...docs); return { insertedCount: docs.length }; },
            updateMany: async () => ({ modifiedCount: 0 }),
            deleteOne: async (query: any) => {
                const idx = mem.findIndex(t => t.id === query.id && t.orgId === query.orgId && t.userId === query.userId);
                if (idx !== -1) { mem.splice(idx, 1); return { deletedCount: 1 }; }
                return { deletedCount: 0 };
            },
        },
        _mem: mem,
    };
}

// ─── 1. TermsService ─────────────────────────────────────────────────────────
test("TermsService: addTerm / listTerms / tenant isolation", async (t) => {
    const { TermsService } = await import("./src/modules/terminology/terms.service");
    const store = makeMockStore() as any;
    const svc = new TermsService(store);

    await t.test("addTerm stores a term with correct fields", async () => {
        const term = await svc.addTerm("org_A", "user_1", { zh: "专利", en: "Patent", domain: "legal" });
        assert.strictEqual(term.zh, "专利");
        assert.strictEqual(term.en, "Patent");
        assert.strictEqual(term.orgId, "org_A");
        assert.strictEqual(term.userId, "user_1");
        assert.ok(term.id.startsWith("term_"), "id should start with term_");
    });

    await t.test("listTerms returns only terms for the given user", async () => {
        await svc.addTerm("org_A", "user_1", { zh: "权利要求", en: "Claim" });
        await svc.addTerm("org_A", "user_2", { zh: "发明", en: "Invention" });
        await svc.addTerm("org_B", "user_1", { zh: "合同", en: "Contract" });

        const user1Terms = await svc.listTerms("org_A", "user_1");
        const user2Terms = await svc.listTerms("org_A", "user_2");

        assert.ok(user1Terms.every(t => t.orgId === "org_A" && t.userId === "user_1"), "user_1 terms should be personal");
        assert.ok(user2Terms.every(t => t.orgId === "org_A" && t.userId === "user_2"), "user_2 terms should be personal");
    });

    await t.test("addTerm throws when zh or en is missing", async () => {
        await assert.rejects(
            () => svc.addTerm("org_A", "user_1", { zh: "", en: "Patent" }),
            /required/i
        );
        await assert.rejects(
            () => svc.addTerm("org_A", "user_1", { zh: "专利", en: "" }),
            /required/i
        );
    });

    await t.test("listTerms returns empty array for unknown org", async () => {
        const terms = await svc.listTerms("org_unknown_xyz", "user_1");
        assert.strictEqual(terms.length, 0);
    });

    await t.test("addTerm defaults domain to 'general'", async () => {
        const term = await svc.addTerm("org_A", "user_1", { zh: "合同", en: "Contract" });
        assert.strictEqual(term.domain, "general");
    });
});
// ─── 2. splitIntoSegments (white-box via translate_document module) ───────────
test("splitIntoSegments: paragraph segmentation logic", async (t) => {
    // We test the logic by calling translate_document with a missing documentId
    // and verifying the error path, then test the segmentation logic directly
    // by importing the module and testing the exported function behavior.

    await t.test("empty documentId returns error immediately", async () => {
        const { translate_document } = await import(
            "../agent-orchestrator/src/legal/tools/translate_document"
        );
        const result = await translate_document.execute({ documentId: "" });
        assert.ok(result.error, "Should return error for empty documentId");
    });

    await t.test("undefined request context returns error immediately", async () => {
        const { translate_document } = await import(
            "../agent-orchestrator/src/legal/tools/translate_document"
        );
        const result = await translate_document.execute({});
        assert.ok(result.error, "Should return error for undefined documentId or context");
    });
});
// ─── 3. DocumentsService.getDocumentText cache-only semantics ────────────────
test("DocumentsService.getDocumentText: cache-only + tri-state response", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    function makeDocStore(docs: any[]) {
        const docMap = new Map<string, any>(docs.map(d => [d.id, d]));
        return {
            documents: {
                findOne: async ({ id }: { id: string }) => docMap.get(id) ?? null,
                updateOne: async ({ id }: { id: string }, update: any) => {
                    const current = docMap.get(id);
                    if (!current) return;
                    if (update?.$set) Object.assign(current, update.$set);
                    if (update?.$unset) {
                        for (const key of Object.keys(update.$unset)) {
                            delete current[key];
                        }
                    }
                }
            }
        };
    }

    await t.test("returns cached text with 200 path", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-text-hit-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");
        await fs.writeFile(`${storagePath}.txt`, "cached text", "utf-8");

        const store = makeDocStore([{
            id: "doc_hit",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing"
        }]);
        const svc = new DocumentsService(store as any, {} as any, {} as any);
        const text = await svc.getDocumentText("doc_hit");
        assert.strictEqual(text, "cached text");
    });

    await t.test("ensureDocumentText(default) reuses exact cache for follow-up context", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-text-exact-fallback-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");
        await fs.writeFile(`${storagePath}.exact.txt`, "exact cached text", "utf-8");

        const store = makeDocStore([{
            id: "doc_exact_fallback",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing",
            parseStatusByMode: {
                default: "processing",
                exact: "completed"
            }
        }]);
        const processor: any = {
            addEmbeddingJob: async () => { throw new Error("should not queue when exact cache exists"); },
            removeQueuedJob: async () => false
        };
        const svc = new DocumentsService(store as any, {} as any, processor);

        const result = await svc.ensureDocumentText("doc_exact_fallback", {
            parseMode: "default",
            maxWaitMs: 20,
            pollMs: 5
        });

        assert.strictEqual(result.filename, "doc.pdf");
        assert.strictEqual(result.text, "exact cached text");
    });

    await t.test("returns 202 when cache miss and parse is pending/processing", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-text-processing-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");

        const store = makeDocStore([{
            id: "doc_processing",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing"
        }]);
        const svc = new DocumentsService(store as any, {} as any, {} as any);

        const startedAt = Date.now();
        await assert.rejects(
            () => svc.getDocumentText("doc_processing"),
            (err: any) => {
                assert.strictEqual(typeof err?.getStatus, "function");
                assert.strictEqual(err.getStatus(), 202);
                const body = err.getResponse();
                assert.strictEqual(body.code, "TEXT_NOT_READY");
                assert.ok((Date.now() - startedAt) < 1000, "should fail fast without 8s polling");
                return true;
            }
        );
    });

    await t.test("owned preview returns catalog sample without starting full parsing", async (t) => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-catalog-preview-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
        const storagePath = path.join(tmpDir, "large.doc");
        await fs.writeFile(storagePath, "raw", "utf-8");
        const store: any = makeDocStore([{
            id: "doc_catalog_preview",
            filename: "large.doc",
            storagePath,
            parseStatus: "pending"
        }]);
        store.documentTextChunks = {
            find: ({ parseMode }: { parseMode: string }) => ({
                sort: () => ({
                    toArray: async () => parseMode === "catalog"
                        ? [{ chunkIndex: 0, text: "first pages and final page" }]
                        : []
                })
            })
        };
        const processor: any = {
            addEmbeddingJob: async () => { throw new Error("catalog preview must not start full parsing"); }
        };
        const svc = new DocumentsService(store, {} as any, processor);

        const payload = await svc.getDocumentTextPayload(
            "doc_catalog_preview",
            "default",
            { allowCatalogPreview: true }
        );

        assert.strictEqual(payload.ready, true);
        assert.strictEqual(payload.partial, true);
        assert.strictEqual(payload.sourceScope, "catalog");
        assert.strictEqual(payload.parseStatus, "pending");
        assert.strictEqual(payload.text, "first pages and final page");
    });

    await t.test("owned preview backfills a missing legacy catalog without starting full parsing", async (t) => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-catalog-backfill-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
        const storagePath = path.join(tmpDir, "legacy.docx");
        await fs.writeFile(storagePath, "raw", "utf-8");
        const store: any = makeDocStore([{
            id: "doc_catalog_backfill",
            caseId: "case_backfill",
            filename: "legacy.docx",
            storagePath,
            parseStatus: "pending",
            catalogStatus: "completed",
            extractedMeta: { category: "legacy" },
        }]);
        store.documentTextChunks = {
            find: () => ({ sort: () => ({ toArray: async () => [] }) })
        };
        const catalogJobs: any[] = [];
        const processor: any = {
            addCatalogJob: async (job: any, options: any) => { catalogJobs.push({ job, options }); },
            addEmbeddingJob: async () => { throw new Error("preview backfill must not start full parsing"); },
        };
        const svc = new DocumentsService(store, {} as any, processor);

        const payload = await svc.getDocumentTextPayload(
            "doc_catalog_backfill",
            "default",
            { allowCatalogPreview: true }
        );

        assert.strictEqual(payload.ready, false);
        assert.strictEqual(payload.sourceScope, "catalog");
        assert.strictEqual(payload.parseStatus, "pending");
        assert.strictEqual(catalogJobs.length, 1);
        assert.strictEqual(catalogJobs[0].options.force, true);
    });

    await t.test("returns 422 when parse failed with parseError", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-text-failed-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");

        const store = makeDocStore([{
            id: "doc_failed",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "failed",
            parseError: "OCR timeout"
        }]);
        const svc = new DocumentsService(store as any, {} as any, {} as any);

        await assert.rejects(
            () => svc.getDocumentText("doc_failed"),
            (err: any) => {
                assert.strictEqual(err.getStatus(), 422);
                const body = err.getResponse();
                assert.strictEqual(body.code, "TEXT_EXTRACTION_FAILED");
                assert.strictEqual(body.message, "OCR timeout");
                return true;
            }
        );
    });
});

test("DocumentsService.waitUntilDocumentReady: waits until ready and cancels on timeout", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    await t.test("returns text once cache is written while processing", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-ready-success-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");

        const doc = {
            id: "doc_ready_ok",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing"
        };
        let findCount = 0;
        const store: any = {
            documents: {
                findOne: async ({ id }: { id: string }) => {
                    if (id !== doc.id) return null;
                    findCount += 1;
                    if (findCount === 3) {
                        await fs.writeFile(`${storagePath}.txt`, "ready text", "utf-8");
                        doc.parseStatus = "completed";
                    }
                    return doc;
                },
                updateOne: async () => ({})
            }
        };
        const processor: any = {
            requestCancellation: async () => { throw new Error("should not cancel on success"); },
            removeQueuedJob: async () => false
        };
        const svc = new DocumentsService(store, {} as any, processor);

        const result = await svc.waitUntilDocumentReady(doc.id, {
            maxWaitMs: 200,
            pollMs: 10,
            cancelOnTimeout: true
        });
        assert.strictEqual(result.filename, "doc.pdf");
        assert.strictEqual(result.text, "ready text");
    });

    await t.test("default wait returns exact cache when the default parse is still processing", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-ready-exact-fallback-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");
        await fs.writeFile(`${storagePath}.exact.txt`, "exact ready text", "utf-8");

        const doc = {
            id: "doc_ready_exact",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing",
            parseStatusByMode: {
                default: "processing",
                exact: "completed"
            }
        };
        const store: any = {
            documents: {
                findOne: async ({ id }: { id: string }) => id === doc.id ? doc : null,
                updateOne: async () => ({})
            }
        };
        const processor: any = {
            requestCancellation: async () => { throw new Error("should not cancel when exact cache exists"); },
            removeQueuedJob: async () => false
        };
        const svc = new DocumentsService(store, {} as any, processor);

        const result = await svc.waitUntilDocumentReady(doc.id, {
            parseMode: "default",
            maxWaitMs: 20,
            pollMs: 5,
            cancelOnTimeout: true
        });

        assert.strictEqual(result.filename, "doc.pdf");
        assert.strictEqual(result.text, "exact ready text");
    });

    await t.test("times out and cancels processing", async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-ready-timeout-"));
        t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
        const storagePath = path.join(tmpDir, "doc.pdf");
        await fs.writeFile(storagePath, "raw", "utf-8");

        const doc: any = {
            id: "doc_ready_timeout",
            filename: "doc.pdf",
            storagePath,
            parseStatus: "processing",
            parseError: ""
        };
        let cancelReason = "";
        let removeCalled = 0;
        const store: any = {
            documents: {
                findOne: async ({ id }: { id: string }) => (id === doc.id ? doc : null),
                updateOne: async (_query: any, update: any) => {
                    if (update?.$set) Object.assign(doc, update.$set);
                    if (update?.$unset) {
                        for (const key of Object.keys(update.$unset)) {
                            delete doc[key];
                        }
                    }
                }
            }
        };
        const processor: any = {
            requestCancellation: async (_docId: string, _parseMode: string, reason: string) => { cancelReason = reason; },
            removeQueuedJob: async () => { removeCalled += 1; return true; }
        };
        const svc = new DocumentsService(store, {} as any, processor);

        await assert.rejects(
            () => svc.waitUntilDocumentReady(doc.id, { maxWaitMs: 30, pollMs: 5, cancelOnTimeout: true }),
            (err: any) => {
                assert.strictEqual(err.getStatus(), 408);
                const body = err.getResponse();
                assert.strictEqual(body.code, "DOCUMENT_PROCESSING_TIMEOUT");
                return true;
            }
        );

        assert.strictEqual(doc.parseStatus, "failed");
        assert.strictEqual(cancelReason, "Cancelled by chat timeout (1s)");
        assert.strictEqual(removeCalled, 1);
    });
});

// ─── 4. DocumentProcessor lock behavior ─────────────────────────────────────
test("DocumentProcessor: OCR lock prevents duplicate processing", async (t) => {
    const { DocumentProcessor } = await import("./src/modules/cases/document.processor");

    await t.test("does not process when lock is already held", async () => {
        let processCount = 0;
        const processor = Object.create(DocumentProcessor.prototype) as any;
        processor.documentsService = {
            processDocumentInternal: async () => { processCount += 1; }
        };
        processor.connection = {
            set: async () => null,
            eval: async () => 0,
            exists: async () => 0,
            del: async () => 1
        };

        await processor.handleProcessJob({
            docId: "doc_1",
            caseId: "case_1",
            storagePath: "/tmp/a.pdf",
            filename: "a.pdf",
            docType: "translation",
            parseMode: "default"
        }, "job_locked");

        assert.strictEqual(processCount, 0);
    });

    await t.test("processes once and releases lock when acquired", async () => {
        let processCount = 0;
        let releaseCount = 0;
        const processor = Object.create(DocumentProcessor.prototype) as any;
        processor.documentsService = {
            processDocumentInternal: async () => { processCount += 1; }
        };
        processor.connection = {
            set: async () => "OK",
            eval: async () => { releaseCount += 1; return 1; },
            exists: async () => 0,
            del: async () => 1
        };

        await processor.handleProcessJob({
            docId: "doc_2",
            caseId: "case_2",
            storagePath: "/tmp/b.pdf",
            filename: "b.pdf",
            docType: "translation",
            parseMode: "default"
        }, "job_ok");

        assert.strictEqual(processCount, 1);
        assert.strictEqual(releaseCount, 1);
    });
});

// ─── 5. Duplicate upload should re-queue when text cache is missing ──────────
test("DocumentsService.uploadDocumentBase64: duplicate without txt cache is pending+requeued", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    let enqueued = 0;
    let catalogEnqueued = 0;
    const docs = new Map<string, any>();
    const store: any = {
        cases: { findOne: async () => null },
        fileRegistry: {
            findOne: async () => ({ raw_hash: "hash", doc_id: "doc_dup" }),
            insertOne: async () => ({}),
            updateOne: async () => ({}),
            updateMany: async () => ({})
        },
        documents: {
            findOne: async ({ id, caseId, contentHash }: any) => {
                if (contentHash && !id) return null;
                if (!id) return null;
                const key = `${id}:${caseId}`;
                if (!docs.has(key)) {
                    docs.set(key, {
                        id,
                        caseId,
                        parseStatus: "completed",
                        filename: "old.pdf",
                        storagePath: "/tmp/old.pdf"
                    });
                }
                return docs.get(key);
            },
            insertOne: async (doc: any) => {
                docs.set(`${doc.id}:${doc.caseId}`, doc);
            },
            updateOne: async ({ id, caseId }: any, update: any) => {
                const key = `${id}:${caseId}`;
                const curr = docs.get(key) ?? { id, caseId };
                if (update?.$set) Object.assign(curr, update.$set);
                if (update?.$unset) {
                    for (const k of Object.keys(update.$unset)) delete curr[k];
                }
                docs.set(key, curr);
            }
        }
    };

    const processor: any = {
        addEmbeddingJob: async () => { enqueued += 1; },
        addCatalogJob: async () => { catalogEnqueued += 1; },
    };

    const svc = new DocumentsService(store, {} as any, processor);
    const result = await svc.uploadDocumentBase64(
        "temp_case_x",
        "lawyer_1",
        "dup.pdf",
        Buffer.from("same-pdf-content").toString("base64"),
        "vectorize"
    );

    assert.notStrictEqual(result.id, "doc_dup");
    assert.strictEqual(result.deduplicated, true);
    assert.strictEqual(result.parseStatus, "pending");
    assert.strictEqual(enqueued, 1);
    assert.strictEqual(catalogEnqueued, 1);
});

test("DocumentsService.uploadDocumentBase64 inherits the shared exact cache version", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-dedup-exact-version-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const storagePath = path.join(tmpDir, "canonical.docx");
    const bytes = Buffer.from("same-office-content");
    await fs.writeFile(storagePath, bytes);
    await fs.writeFile(`${storagePath}.exact.txt`, "正文精确缓存", "utf-8");
    const contentHash = crypto.createHash("sha256").update(bytes).digest("hex");
    const canonical = {
        id: "doc_canonical",
        lawyerId: "lawyer_1",
        caseId: "temp_old",
        filename: "canonical.docx",
        storagePath,
        contentHash,
        parseVersionByMode: { exact: "pdf-layout-blocks-v26" },
        extractionAuditByMode: {
            exact: {
                version: 1,
                docId: "doc_canonical",
                filename: "canonical.docx",
                parseMode: "exact",
                strategy: "office_native_with_graphics_ocr",
                status: "passed",
                inputObjectCount: 0,
                eligibleInputCount: 0,
                completedInputIds: [],
                textDetectedInputIds: [],
                skippedByPolicyInputIds: [],
                failedInputIds: [],
                failures: [],
                circuitBreakerOpened: false,
                retryable: true,
                sourceCharacterCount: 7,
                checkedAt: new Date().toISOString(),
            },
        },
        parseStatusByMode: { default: "pending", exact: "completed" },
        catalogStatus: "pending",
        ragStatus: "not_indexed",
    };
    let inserted: any = null;
    const store: any = {
        cases: { findOne: async () => null },
        fileRegistry: {
            findOne: async () => ({ doc_id: canonical.id, storage_path: storagePath }),
            updateOne: async () => ({}),
        },
        documents: {
            findOne: async (query: any) => {
                if (query?.$or) return null;
                if (query?.id === canonical.id) return canonical;
                if (inserted && query?.id === inserted.id) return inserted;
                return null;
            },
            insertOne: async (doc: any) => { inserted = doc; },
            updateOne: async () => ({}),
        },
    };
    const processor: any = { addCatalogJob: async () => ({}) };
    const service = new DocumentsService(store, {} as any, processor);

    const result = await service.uploadDocumentBase64(
        "temp_new",
        "lawyer_1",
        "canonical.docx",
        bytes.toString("base64"),
        "agent_read",
    );

    assert.equal(result.deduplicated, true);
    assert.equal(result.storagePath, storagePath);
    assert.equal(result.parseStatusByMode?.exact, "completed");
    assert.equal(result.parseVersionByMode?.exact, "pdf-layout-blocks-v26");
    assert.equal(result.extractionAuditByMode?.exact?.status, "passed");
    assert.equal(result.extractionAuditByMode?.exact?.docId, result.id);
});

// ─── 6. Ark OCR provider lifecycle ────────────────────────────────────────────
test("DocumentProcessor.addCatalogJob: force retry uses a fresh job id", async () => {
    const { DocumentProcessor } = await import("./src/modules/cases/document.processor");
    const jobIds: string[] = [];
    const payloads: any[] = [];
    const processor = Object.create(DocumentProcessor.prototype) as any;
    processor.catalogQueue = {
        add: async (_name: string, data: unknown, options: { jobId: string }) => {
            jobIds.push(options.jobId);
            payloads.push(data);
        },
    };
    const job = {
        docId: "doc_catalog_retry",
        caseId: "case_1",
        storagePath: "/tmp/retry.pdf",
        filename: "retry.pdf",
        docType: "document",
        parseMode: "default",
    } as const;

    await processor.addCatalogJob(job);
    await processor.addCatalogJob(job, { force: true });

    assert.strictEqual(jobIds.length, 2);
    assert.ok(jobIds[1]!.startsWith(`${jobIds[0]}_`));
    assert.notStrictEqual(jobIds[0], jobIds[1]);
    assert.strictEqual(payloads[0].forceCatalog, false);
    assert.strictEqual(payloads[1].forceCatalog, true);
});

test("ArkFile: extractTextWithArk upload -> responses -> delete", async (t) => {
    const { extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-success-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const filePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(filePath, "pdf-bytes", "utf-8");

    const originalFetch = globalThis.fetch;
    const originalEnv = {
        ARK_API_KEY: process.env.ARK_API_KEY,
        ARK_BASE_URL: process.env.ARK_BASE_URL,
        ARK_OCR_MODEL: process.env.ARK_OCR_MODEL
    };
    const calls: { url: string; method: string }[] = [];

    process.env.ARK_API_KEY = "ark_test_key";
    process.env.ARK_BASE_URL = "https://ark.test/api/v3";
    process.env.ARK_OCR_MODEL = "doubao-test";

    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);
        calls.push({ url: urlStr, method });

        if (urlStr === "https://ark.test/api/v3/files" && method === "POST") {
            return new Response(JSON.stringify({ id: "file_ok_1" }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/files/file_ok_1" && method === "GET") {
            return new Response(JSON.stringify({ id: "file_ok_1", state: "active" }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/responses" && method === "POST") {
            return new Response(JSON.stringify({ output_text: "ark extracted text" }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/files/file_ok_1" && method === "DELETE") {
            return new Response("", { status: 200 });
        }
        return new Response("not found", { status: 404 });
    }) as any;

    try {
        const text = await extractTextWithArk(filePath, "sample.pdf");
        assert.strictEqual(text, "ark extracted text");
        assert.deepStrictEqual(calls.map(c => `${c.method} ${c.url}`), [
            "POST https://ark.test/api/v3/files",
            "GET https://ark.test/api/v3/files/file_ok_1",
            "POST https://ark.test/api/v3/responses",
            "DELETE https://ark.test/api/v3/files/file_ok_1"
        ]);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
        process.env.ARK_BASE_URL = originalEnv.ARK_BASE_URL;
        process.env.ARK_OCR_MODEL = originalEnv.ARK_OCR_MODEL;
    }
});

test("ArkFile: upload failure throws contextual error", async () => {
    const { extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-upload-fail-"));
    try {
        const filePath = path.join(tmpDir, "fail.pdf");
        await fs.writeFile(filePath, "pdf-bytes", "utf-8");

        const originalFetch = globalThis.fetch;
        const originalEnv = {
            ARK_API_KEY: process.env.ARK_API_KEY,
            ARK_BASE_URL: process.env.ARK_BASE_URL
        };
        process.env.ARK_API_KEY = "ark_test_key";
        process.env.ARK_BASE_URL = "https://ark.test/api/v3";

        globalThis.fetch = (async () => new Response("bad upload", { status: 401 })) as any;

        try {
            await assert.rejects(
                () => extractTextWithArk(filePath, "fail.pdf"),
                /File upload failed \(401\)/
            );
        } finally {
            globalThis.fetch = originalFetch;
            process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
            process.env.ARK_BASE_URL = originalEnv.ARK_BASE_URL;
        }
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test("ArkFile: responses failure still attempts delete", async () => {
    const { extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-response-fail-"));
    try {
        const filePath = path.join(tmpDir, "fail-response.pdf");
        await fs.writeFile(filePath, "pdf-bytes", "utf-8");

        const originalFetch = globalThis.fetch;
        const originalEnv = {
            ARK_API_KEY: process.env.ARK_API_KEY,
            ARK_BASE_URL: process.env.ARK_BASE_URL
        };
        process.env.ARK_API_KEY = "ark_test_key";
        process.env.ARK_BASE_URL = "https://ark.test/api/v3";

        const methods: string[] = [];
        globalThis.fetch = (async (url: any, init?: any) => {
            const method = init?.method || "GET";
            methods.push(`${method} ${String(url)}`);
            if (String(url).endsWith("/files") && method === "POST") {
                return new Response(JSON.stringify({ id: "file_fail_1" }), { status: 200 });
            }
            if (String(url).endsWith("/files/file_fail_1") && method === "GET") {
                return new Response(JSON.stringify({ id: "file_fail_1", state: "active" }), { status: 200 });
            }
            if (String(url).endsWith("/responses") && method === "POST") {
                return new Response("response failed", { status: 500 });
            }
            if (String(url).endsWith("/files/file_fail_1") && method === "DELETE") {
                return new Response("", { status: 200 });
            }
            return new Response("not found", { status: 404 });
        }) as any;

        try {
            await assert.rejects(
                () => extractTextWithArk(filePath, "fail-response.pdf"),
                /Responses request failed \(500\)/
            );
            assert.ok(
                methods.includes("DELETE https://ark.test/api/v3/files/file_fail_1"),
                "delete should be attempted in finally"
            );
        } finally {
            globalThis.fetch = originalFetch;
            process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
            process.env.ARK_BASE_URL = originalEnv.ARK_BASE_URL;
        }
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test("ArkFile: delete failure only warns and does not fail extraction", async () => {
    const { extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-delete-fail-"));
    try {
        const filePath = path.join(tmpDir, "delete-fail.pdf");
        await fs.writeFile(filePath, "pdf-bytes", "utf-8");

        const originalFetch = globalThis.fetch;
        const originalWarn = console.warn;
        const originalEnv = {
            ARK_API_KEY: process.env.ARK_API_KEY,
            ARK_BASE_URL: process.env.ARK_BASE_URL
        };
        process.env.ARK_API_KEY = "ark_test_key";
        process.env.ARK_BASE_URL = "https://ark.test/api/v3";

        let warned = false;
        console.warn = (() => { warned = true; }) as any;
        globalThis.fetch = (async (url: any, init?: any) => {
            const method = init?.method || "GET";
            if (String(url).endsWith("/files") && method === "POST") {
                return new Response(JSON.stringify({ id: "file_del_fail_1" }), { status: 200 });
            }
            if (String(url).endsWith("/files/file_del_fail_1") && method === "GET") {
                return new Response(JSON.stringify({ id: "file_del_fail_1", state: "active" }), { status: 200 });
            }
            if (String(url).endsWith("/responses") && method === "POST") {
                return new Response(JSON.stringify({ output_text: "text ok" }), { status: 200 });
            }
            if (String(url).endsWith("/files/file_del_fail_1") && method === "DELETE") {
                return new Response("cannot delete", { status: 500 });
            }
            return new Response("not found", { status: 404 });
        }) as any;

        try {
            const text = await extractTextWithArk(filePath, "delete-fail.pdf");
            assert.strictEqual(text, "text ok");
            assert.strictEqual(warned, true);
        } finally {
            globalThis.fetch = originalFetch;
            console.warn = originalWarn;
            process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
            process.env.ARK_BASE_URL = originalEnv.ARK_BASE_URL;
        }
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test("ArkFile: waitForArkFileReady handles processing/failed/timeout", async () => {
    const { waitForArkFileReady } = await import("./src/modules/cases/ark-file");
    const originalFetch = globalThis.fetch;
    const originalEnv = {
        ARK_API_KEY: process.env.ARK_API_KEY
    };
    process.env.ARK_API_KEY = "ark_test_key";

    try {
        // processing -> active
        {
            let getCount = 0;
            globalThis.fetch = (async (url: any, init?: any) => {
                const method = init?.method || "GET";
                if (method === "GET" && String(url).includes("/files/file_wait_ok")) {
                    getCount += 1;
                    if (getCount === 1) {
                        return new Response(JSON.stringify({ id: "file_wait_ok", state: "processing" }), { status: 200 });
                    }
                    return new Response(JSON.stringify({ id: "file_wait_ok", state: "active" }), { status: 200 });
                }
                return new Response("not found", { status: 404 });
            }) as any;

            const info = await waitForArkFileReady("file_wait_ok", { pollMs: 1, timeoutMs: 1000 });
            assert.strictEqual(info.state, "active");
            assert.ok(getCount >= 2);
        }

        // failed immediate
        {
            globalThis.fetch = (async () =>
                new Response(JSON.stringify({ id: "file_wait_failed", state: "failed", message: "bad file" }), { status: 200 })) as any;
            await assert.rejects(
                () => waitForArkFileReady("file_wait_failed", { pollMs: 1, timeoutMs: 100 }),
                /failed state=failed/
            );
        }

        // timeout when still processing
        {
            globalThis.fetch = (async () =>
                new Response(JSON.stringify({ id: "file_wait_timeout", state: "processing" }), { status: 200 })) as any;
            await assert.rejects(
                () => waitForArkFileReady("file_wait_timeout", { pollMs: 5, timeoutMs: 20 }),
                /Timeout waiting file/
            );
        }
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
    }
});

test("ArkFile: cancellation check aborts extraction and still deletes remote file", async () => {
    const { DocumentProcessingCancelledError, extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-cancel-"));
    try {
        const filePath = path.join(tmpDir, "cancel.pdf");
        await fs.writeFile(filePath, "pdf-bytes", "utf-8");

        const originalFetch = globalThis.fetch;
        const originalEnv = { ARK_API_KEY: process.env.ARK_API_KEY };
        process.env.ARK_API_KEY = "ark_test_key";

        let deleteCalled = false;
        globalThis.fetch = (async (url: any, init?: any) => {
            const method = init?.method || "GET";
            const urlStr = String(url);
            if (urlStr.endsWith("/files") && method === "POST") {
                return new Response(JSON.stringify({ id: "file_cancel_1" }), { status: 200 });
            }
            if (urlStr.endsWith("/files/file_cancel_1") && method === "DELETE") {
                deleteCalled = true;
                return new Response("", { status: 200 });
            }
            return new Response(JSON.stringify({ id: "file_cancel_1", state: "processing" }), { status: 200 });
        }) as any;

        let checks = 0;
        try {
            await assert.rejects(
                () => extractTextWithArk(filePath, "cancel.pdf", undefined, {
                    cancellationCheck: async () => {
                        checks += 1;
                        return checks >= 2;
                    }
                }),
                (err: any) => err instanceof DocumentProcessingCancelledError
            );
            assert.strictEqual(deleteCalled, true);
        } finally {
            globalThis.fetch = originalFetch;
            process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
        }
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test("ArkFile: retries InvalidState then succeeds", async () => {
    const { extractTextWithArk } = await import("./src/modules/cases/ark-file");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ark-file-invalid-state-retry-"));
    try {
        const filePath = path.join(tmpDir, "retry.pdf");
        await fs.writeFile(filePath, "pdf-bytes", "utf-8");

        const originalFetch = globalThis.fetch;
        const originalEnv = {
            ARK_API_KEY: process.env.ARK_API_KEY
        };
        process.env.ARK_API_KEY = "ark_test_key";

        let responseAttempt = 0;
        globalThis.fetch = (async (url: any, init?: any) => {
            const method = init?.method || "GET";
            const urlStr = String(url);
            if (urlStr.endsWith("/files") && method === "POST") {
                return new Response(JSON.stringify({ id: "file_retry_1" }), { status: 200 });
            }
            if (urlStr.endsWith("/files/file_retry_1") && method === "GET") {
                return new Response(JSON.stringify({ id: "file_retry_1", state: "active" }), { status: 200 });
            }
            if (urlStr.endsWith("/responses") && method === "POST") {
                responseAttempt += 1;
                if (responseAttempt < 3) {
                    return new Response(
                        JSON.stringify({
                            error: {
                                code: "OperationDenied.InvalidState",
                                message: "file is processing",
                                type: "Forbidden",
                                param: "file_id"
                            }
                        }),
                        { status: 403 }
                    );
                }
                return new Response(JSON.stringify({ output_text: "retry success" }), { status: 200 });
            }
            if (urlStr.endsWith("/files/file_retry_1") && method === "DELETE") {
                return new Response("", { status: 200 });
            }
            return new Response("not found", { status: 404 });
        }) as any;

        try {
            const text = await extractTextWithArk(filePath, "retry.pdf");
            assert.strictEqual(text, "retry success");
            assert.strictEqual(responseAttempt, 3);
        } finally {
            globalThis.fetch = originalFetch;
            process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
        }
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

// ─── 7. DocumentsService OCR routing should use Ark ───────────────────────────
test("DocumentsService OCR falls back to agent legal-vision when the configured provider fails", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const originalFetch = globalThis.fetch;
    const originalEnv = {
        DOCUMENT_OCR_PROVIDER: process.env.DOCUMENT_OCR_PROVIDER,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_TRANSPORT: process.env.GEMINI_FILE_TRANSPORT,
    };
    process.env.DOCUMENT_OCR_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "gemini_test_key";
    process.env.GEMINI_BASE_URL = "https://gemini.test";
    process.env.GEMINI_FILE_TRANSPORT = "inline";
    globalThis.fetch = (async () => new Response("provider unavailable", { status: 503 })) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-vision-fallback-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const imagePath = path.join(tmpDir, "page.jpg");
    await fs.writeFile(imagePath, Buffer.from("image-bytes"));
    let visionPayload: any = null;
    const service = new DocumentsService(
        {} as any,
        {
            extractDocumentVisionText: async (payload: any) => {
                visionPayload = payload;
                return { text: "Application number: CN202600000001.1" };
            },
        } as any,
        {} as any
    );

    try {
        const text = await (service as any).extractTextWithOcrFallback(imagePath, "page.jpg");
        assert.match(text, /CN202600000001\.1/);
        assert.strictEqual(visionPayload.mimeType, "image/jpeg");
        assert.strictEqual(visionPayload.pageNumber, 1);
        assert.strictEqual(visionPayload.totalPages, 1);
        assert.ok(visionPayload.imageBase64.length > 0);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.DOCUMENT_OCR_PROVIDER = originalEnv.DOCUMENT_OCR_PROVIDER;
        process.env.GEMINI_API_KEY = originalEnv.GEMINI_API_KEY;
        process.env.GEMINI_BASE_URL = originalEnv.GEMINI_BASE_URL;
        process.env.GEMINI_FILE_TRANSPORT = originalEnv.GEMINI_FILE_TRANSPORT;
    }
});

test("DocumentsService OCR preserves terminal primary status for circuit breaking", async (t) => {
    const {
        DocumentsService,
        DocumentOcrProviderChainError,
    } = await import("./src/modules/cases/documents.service");
    const originalFetch = globalThis.fetch;
    const originalEnv = {
        DOCUMENT_OCR_PROVIDER: process.env.DOCUMENT_OCR_PROVIDER,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_TRANSPORT: process.env.GEMINI_FILE_TRANSPORT,
    };
    process.env.DOCUMENT_OCR_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "gemini_test_key";
    process.env.GEMINI_BASE_URL = "https://gemini.test";
    process.env.GEMINI_FILE_TRANSPORT = "inline";
    globalThis.fetch = (async () => new Response("quota exhausted", { status: 403 })) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-vision-circuit-breaker-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const imagePath = path.join(tmpDir, "page.jpg");
    await fs.writeFile(imagePath, Buffer.from("image-bytes"));
    const service = new DocumentsService(
        {} as any,
        { extractDocumentVisionText: async () => { throw new Error("fallback unavailable"); } } as any,
        {} as any,
    );

    try {
        await assert.rejects(
            () => (service as any).extractTextWithOcrFallback(imagePath, "page.jpg"),
            (error: any) => {
                assert.ok(error instanceof DocumentOcrProviderChainError);
                assert.equal(error.code, "DOCUMENT_OCR_PROVIDER_CHAIN_FAILED");
                assert.equal(error.primaryStatus, 403);
                assert.equal(error.retryable, false);
                return true;
            },
        );
    } finally {
        globalThis.fetch = originalFetch;
        process.env.DOCUMENT_OCR_PROVIDER = originalEnv.DOCUMENT_OCR_PROVIDER;
        process.env.GEMINI_API_KEY = originalEnv.GEMINI_API_KEY;
        process.env.GEMINI_BASE_URL = originalEnv.GEMINI_BASE_URL;
        process.env.GEMINI_FILE_TRANSPORT = originalEnv.GEMINI_FILE_TRANSPORT;
    }
});

test("DocumentsService legal-vision fallback retries a failed page and preserves other readable pages", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-vision-partial-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const pdfPath = path.join(tmpDir, "multi-page.pdf");
    await fs.writeFile(pdfPath, Buffer.from("pdf"));

    const pageAttempts = new Map<number, number>();
    const service = new DocumentsService(
        {} as any,
        {
            extractDocumentVisionText: async (payload: any) => {
                const attempts = (pageAttempts.get(payload.pageNumber) || 0) + 1;
                pageAttempts.set(payload.pageNumber, attempts);
                if (payload.pageNumber === 2) throw new Error("forced timeout");
                return { text: `Readable page ${payload.pageNumber}` };
            },
        } as any,
        {} as any,
    );
    (service as any).runCommand = async (_command: string, args: string[]) => {
        const outputPrefix = args[args.length - 1]!;
        await Promise.all([1, 2, 3].map(page => fs.writeFile(`${outputPrefix}-${page}.jpg`, Buffer.from(`page-${page}`))));
    };

    const text = await (service as any).extractTextWithAgentVisionFallback(pdfPath, "multi-page.pdf");
    assert.match(text, /Readable page 1/);
    assert.match(text, /Readable page 3/);
    assert.match(text, /PAGE_OCR_FAILED/);
    assert.strictEqual(pageAttempts.get(2), 2);
});

test("DocumentsService legal-vision fallback fails when every page is unreadable", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-vision-empty-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const pdfPath = path.join(tmpDir, "unreadable.pdf");
    await fs.writeFile(pdfPath, Buffer.from("pdf"));
    const service = new DocumentsService(
        {} as any,
        { extractDocumentVisionText: async () => { throw new Error("forced timeout"); } } as any,
        {} as any,
    );
    (service as any).runCommand = async (_command: string, args: string[]) => {
        const outputPrefix = args[args.length - 1]!;
        await fs.writeFile(`${outputPrefix}-1.jpg`, Buffer.from("page-1"));
    };
    await assert.rejects(
        () => (service as any).extractTextWithAgentVisionFallback(pdfPath, "unreadable.pdf"),
        /produced no readable pages/,
    );
});

test("DocumentsService legal-vision fallback opens its circuit after repeated transport timeouts", async (t) => {
    const {
        DocumentsService,
        resolveDocumentVisionFallbackConfig,
    } = await import("./src/modules/cases/documents.service");
    assert.deepEqual(resolveDocumentVisionFallbackConfig({} as NodeJS.ProcessEnv), {
        concurrency: 2,
        attempts: 2,
        budgetMs: 300_000,
        transportFailureThreshold: 2,
    });

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-vision-stop-loss-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const pdfPath = path.join(tmpDir, "many-pages.pdf");
    await fs.writeFile(pdfPath, Buffer.from("pdf"));
    const attemptedPages: number[] = [];
    const timeoutError = Object.assign(new Error("Timeout has occurred"), { name: "TimeoutError" });
    const service = new DocumentsService(
        {} as any,
        {
            extractDocumentVisionText: async (payload: any) => {
                attemptedPages.push(payload.pageNumber);
                throw timeoutError;
            },
        } as any,
        {} as any,
    );
    (service as any).runCommand = async (_command: string, args: string[]) => {
        const outputPrefix = args[args.length - 1]!;
        await Promise.all([1, 2, 3, 4, 5].map(page => (
            fs.writeFile(`${outputPrefix}-${page}.jpg`, Buffer.from(`page-${page}`))
        )));
    };

    await assert.rejects(
        () => (service as any).extractTextWithAgentVisionFallback(pdfPath, "many-pages.pdf"),
        /produced no readable pages/,
    );
    assert.ok(new Set(attemptedPages).size <= 3, `unexpected attempted pages: ${attemptedPages.join(",")}`);
    assert.ok(attemptedPages.length <= 6, `unexpected total attempts: ${attemptedPages.length}`);
});

test("DocumentsService.processDocumentInternal routes PDF/image/doc-fallback OCR to Ark", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalEnv = {
        DOCUMENT_OCR_PROVIDER: process.env.DOCUMENT_OCR_PROVIDER,
        ARK_API_KEY: process.env.ARK_API_KEY,
        ARK_BASE_URL: process.env.ARK_BASE_URL,
        LITELLM_PROXY_BASE_URL: process.env.LITELLM_PROXY_BASE_URL,
        LITELLM_MASTER_KEY: process.env.LITELLM_MASTER_KEY,
        QDRANT_URL: process.env.QDRANT_URL
    };
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";
    process.env.ARK_BASE_URL = "https://ark.test/api/v3";
    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "litellm_test_key";
    process.env.QDRANT_URL = "https://qdrant.test";

    const calls: string[] = [];
    let uploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);
        calls.push(`${method} ${urlStr}`);

        if (urlStr === "https://ark.test/api/v3/files" && method === "POST") {
            uploadCount += 1;
            return new Response(JSON.stringify({ id: `file_route_${uploadCount}` }), { status: 200 });
        }
        if (urlStr.startsWith("https://ark.test/api/v3/files/file_route_") && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/responses" && method === "POST") {
            return new Response(JSON.stringify({ output_text: "ark ocr text" }), { status: 200 });
        }
        if (urlStr.startsWith("https://ark.test/api/v3/files/file_route_") && method === "DELETE") {
            return new Response("", { status: 200 });
        }
        if (urlStr === "https://litellm.test/v1/embeddings" && method === "POST") {
            return new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200 });
        }
        if (urlStr === "https://qdrant.test/collections/cases_collection/points?wait=true" && method === "PUT") {
            return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
    }) as any;

    const store: any = {
        documents: {
            findOne: async () => null,
            updateOne: async () => ({})
        }
    };
    const agentClientService: any = {
        extractDocumentIntelligence: async () => ({ ok: true })
    };
    const service = new DocumentsService(store, agentClientService, {} as any);
    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command !== "soffice") {
            throw new Error(`unexpected command: ${command}`);
        }
        const outDir = args[args.indexOf("--outdir") + 1]!;
        const inputPath = args[args.length - 1]!;
        await fs.writeFile(path.join(outDir, `${path.parse(inputPath).name}.pdf`), "pdf", "utf-8");
    };

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-route-ark-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const mammoth = require("mammoth");
    const originalExtractRawText = mammoth.extractRawText;
    mammoth.extractRawText = async (...args: any[]) => originalExtractRawText(...args);

    try {
        const pdfPath = path.join(tmpDir, "sample.pdf");
        await fs.writeFile(pdfPath, "pdf bytes", "utf-8");
        await service.processDocumentInternal("doc_pdf", "case_1", pdfPath, "sample.pdf", "translation");
        assert.ok(calls.includes("POST https://ark.test/api/v3/responses"), "pdf should call Ark responses");

        const imagePath = path.join(tmpDir, "sample.jpg");
        await fs.writeFile(imagePath, "image bytes", "utf-8");
        await service.processDocumentInternal("doc_img", "case_1", imagePath, "sample.jpg", "translation");
        assert.ok(calls.filter(x => x === "POST https://ark.test/api/v3/responses").length >= 2, "image should call Ark responses");

        const docPath = path.join(tmpDir, "sample.doc");
        await fs.writeFile(docPath, Buffer.from("not-a-valid-doc"));
        mammoth.extractRawText = async () => { throw new Error("forced .doc fallback"); };
        await service.processDocumentInternal("doc_old", "case_1", docPath, "sample.doc", "translation");
        assert.ok(calls.filter(x => x === "POST https://ark.test/api/v3/responses").length >= 3, ".doc fallback should call Ark responses");
    } finally {
        mammoth.extractRawText = originalExtractRawText;
        globalThis.fetch = originalFetch;
        process.env.DOCUMENT_OCR_PROVIDER = originalEnv.DOCUMENT_OCR_PROVIDER;
        process.env.ARK_API_KEY = originalEnv.ARK_API_KEY;
        process.env.ARK_BASE_URL = originalEnv.ARK_BASE_URL;
        process.env.LITELLM_PROXY_BASE_URL = originalEnv.LITELLM_PROXY_BASE_URL;
        process.env.LITELLM_MASTER_KEY = originalEnv.LITELLM_MASTER_KEY;
        process.env.QDRANT_URL = originalEnv.QDRANT_URL;
    }
});

test("DocumentsService.processDocumentInternal routes OCR to Gemini when provider=gemini", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    const originalFetch = globalThis.fetch;
    const originalGeminiKey = process.env.GEMINI_API_KEY;
    const originalGeminiBase = process.env.GEMINI_BASE_URL;
    const originalGeminiTransport = process.env.GEMINI_FILE_TRANSPORT;
    const originalGeminiModel = process.env.GEMINI_FILE_MODEL;
    const originalLiteLLM = process.env.LITELLM_PROXY_BASE_URL;
    const originalLiteLLMKey = process.env.LITELLM_MASTER_KEY;
    const originalQdrant = process.env.QDRANT_URL;

    process.env.DOCUMENT_OCR_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "gemini_test_key";
    process.env.GEMINI_BASE_URL = "https://gemini.test";
    process.env.GEMINI_FILE_TRANSPORT = "inline";
    process.env.GEMINI_FILE_MODEL = "gemini-test-model";
    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "litellm_test_key";
    process.env.QDRANT_URL = "https://qdrant.test";

    let geminiCalls = 0;

    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);
        if (urlStr.startsWith("https://gemini.test/v1beta/models/gemini-test-model:generateContent") && method === "POST") {
            geminiCalls += 1;
            return new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: "gemini ocr text" }] } }]
            }), { status: 200 });
        }
        if (urlStr === "https://litellm.test/v1/embeddings" && method === "POST") {
            return new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200 });
        }
        if (urlStr === "https://qdrant.test/collections/cases_collection/points?wait=true" && method === "PUT") {
            return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
    }) as any;

    const store: any = {
        documents: {
            findOne: async () => null,
            updateOne: async () => ({})
        }
    };
    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({ ok: true }) } as any,
        { isCancellationRequested: async () => false } as any
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-route-gemini-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const pdfPath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(pdfPath, "pdf bytes", "utf-8");

    try {
        await service.processDocumentInternal("doc_pdf_gem", "case_1", pdfPath, "sample.pdf", "translation");
        assert.strictEqual(geminiCalls, 1);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
        process.env.GEMINI_API_KEY = originalGeminiKey;
        process.env.GEMINI_BASE_URL = originalGeminiBase;
        process.env.GEMINI_FILE_TRANSPORT = originalGeminiTransport;
        process.env.GEMINI_FILE_MODEL = originalGeminiModel;
        process.env.LITELLM_PROXY_BASE_URL = originalLiteLLM;
        process.env.LITELLM_MASTER_KEY = originalLiteLLMKey;
        process.env.QDRANT_URL = originalQdrant;
    }
});

test("GeminiFile: inline transport uses generateContent with inlineData", async (t) => {
    const geminiModule = await import("./src/modules/cases/gemini-file");
    const originalEnv = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_TRANSPORT: process.env.GEMINI_FILE_TRANSPORT,
        GEMINI_FILE_MODEL: process.env.GEMINI_FILE_MODEL,
    };
    const originalFetch = globalThis.fetch;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-inline-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const imagePath = path.join(tmpDir, "page.png");
    await fs.writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const restoreEnv = (key: string, value: string | undefined) => {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    };

    try {
        process.env.GEMINI_API_KEY = "nova_test_key";
        process.env.GEMINI_BASE_URL = "https://us.novaiapi.com";
        process.env.GEMINI_FILE_TRANSPORT = "inline";
        process.env.GEMINI_FILE_MODEL = "gemini-test-model";

        let capturedUrl = "";
        let capturedBody: any = null;
        globalThis.fetch = (async (url: any, init?: any) => {
            capturedUrl = String(url);
            capturedBody = JSON.parse(String(init?.body || "{}"));
            return new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: "inline OCR text" }] } }]
            }), { status: 200 });
        }) as any;

        const text = await geminiModule.extractTextWithGemini(imagePath, "page.png", "OCR this page");
        assert.strictEqual(text, "inline OCR text");
        assert.ok(capturedUrl.startsWith("https://us.novaiapi.com/v1beta/models/gemini-test-model:generateContent"));
        assert.strictEqual(capturedBody.contents[0].parts[0].inlineData.mimeType, "image/png");
        assert.ok(capturedBody.contents[0].parts[0].inlineData.data.length > 0);
    } finally {
        globalThis.fetch = originalFetch;
        restoreEnv("GEMINI_API_KEY", originalEnv.GEMINI_API_KEY);
        restoreEnv("GEMINI_BASE_URL", originalEnv.GEMINI_BASE_URL);
        restoreEnv("GEMINI_FILE_TRANSPORT", originalEnv.GEMINI_FILE_TRANSPORT);
        restoreEnv("GEMINI_FILE_MODEL", originalEnv.GEMINI_FILE_MODEL);
    }
});

test("GeminiFile: batch OCR sends independent images once and maps every object id", async (t) => {
    const geminiModule = await import("./src/modules/cases/gemini-file");
    const originalEnv = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_MODEL: process.env.GEMINI_FILE_MODEL,
    };
    const originalFetch = globalThis.fetch;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-batch-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const restoreEnv = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    };

    try {
        process.env.GEMINI_API_KEY = "nova_test_key";
        process.env.GEMINI_BASE_URL = "https://us.novaiapi.com";
        process.env.GEMINI_FILE_MODEL = "gemini-test-model";
        const firstPath = path.join(tmpDir, "first.png");
        const secondPath = path.join(tmpDir, "second.png");
        await Promise.all([
            fs.writeFile(firstPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01])),
            fs.writeFile(secondPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x02])),
        ]);

        let requestCount = 0;
        let capturedBody: any = null;
        globalThis.fetch = (async (_url: any, init?: any) => {
            requestCount += 1;
            capturedBody = JSON.parse(String(init?.body || "{}"));
            return new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: JSON.stringify({
                    items: {
                        "graphic-object-1": "first label",
                        "graphic-object-2": "second label",
                    },
                }) }] } }],
                usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
            }), { status: 200 });
        }) as any;

        const result = await geminiModule.extractTextWithGeminiBatch([
            { id: "graphic-object-1", localPath: firstPath, filename: "first.png" },
            { id: "graphic-object-2", localPath: secondPath, filename: "second.png" },
        ], "Transcribe labels exactly");

        assert.strictEqual(requestCount, 1);
        assert.deepStrictEqual(result, {
            "graphic-object-1": "first label",
            "graphic-object-2": "second label",
        });
        const parts = capturedBody.contents[0].parts;
        assert.strictEqual(parts.filter((part: any) => part.inlineData).length, 2);
        assert.strictEqual(capturedBody.generationConfig.responseMimeType, "application/json");
    } finally {
        globalThis.fetch = originalFetch;
        restoreEnv("GEMINI_API_KEY", originalEnv.GEMINI_API_KEY);
        restoreEnv("GEMINI_BASE_URL", originalEnv.GEMINI_BASE_URL);
        restoreEnv("GEMINI_FILE_MODEL", originalEnv.GEMINI_FILE_MODEL);
    }
});

test("GeminiFile: layout OCR preserves coordinates, style, rotation, and non-translatable regions", async (t) => {
    const geminiModule = await import("./src/modules/cases/gemini-file");
    const originalEnv = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_MODEL: process.env.GEMINI_FILE_MODEL,
    };
    const originalFetch = globalThis.fetch;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-layout-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const restoreEnv = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    };

    try {
        process.env.GEMINI_API_KEY = "nova_test_key";
        process.env.GEMINI_BASE_URL = "https://us.novaiapi.com";
        process.env.GEMINI_FILE_MODEL = "gemini-test-model";
        const imagePath = path.join(tmpDir, "page.png");
        await fs.writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]));
        globalThis.fetch = (async () => new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
                pages: [{
                    id: "page-1",
                    blocks: [
                        { kind: "title", text: "PATENT APPLICATION", box2d: [30, 60, 100, 700], rotation: 0, readingOrder: 0, translate: true, style: { bold: true, fontScale: "xl", align: "left" } },
                        { kind: "figure_text", text: "START", box2d: [700, 300, 760, 520], rotation: 90, readingOrder: 1, translate: true },
                        { kind: "formula", text: "x = y + 1", box2d: [800, 100, 850, 400], rotation: 0, readingOrder: 2, translate: true },
                    ],
                }],
            }) }] } }],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 30, totalTokenCount: 80 },
        }), { status: 200 })) as any;

        const result = await geminiModule.extractLayoutWithGeminiBatch(
            [{ id: "page-1", localPath: imagePath, filename: "page.png" }],
            "Return visual layout JSON",
        );
        const page = result["page-1"]!;
        assert.strictEqual(page.pageNumber, 1);
        assert.deepStrictEqual(page.blocks[0]?.box2d, [30, 60, 100, 700]);
        assert.strictEqual(page.blocks[0]?.style?.bold, true);
        assert.strictEqual(page.blocks[1]?.rotation, 90);
        assert.strictEqual(page.blocks[2]?.translate, false);
    } finally {
        globalThis.fetch = originalFetch;
        restoreEnv("GEMINI_API_KEY", originalEnv.GEMINI_API_KEY);
        restoreEnv("GEMINI_BASE_URL", originalEnv.GEMINI_BASE_URL);
        restoreEnv("GEMINI_FILE_MODEL", originalEnv.GEMINI_FILE_MODEL);
    }
});

test("GeminiFile: layout MAX_TOKENS recovers the page in whitespace-aligned bands", async (t) => {
    const geminiModule = await import("./src/modules/cases/gemini-file");
    const originalEnv = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
        GEMINI_FILE_MODEL: process.env.GEMINI_FILE_MODEL,
        GEMINI_LAYOUT_MAX_OUTPUT_TOKENS: process.env.GEMINI_LAYOUT_MAX_OUTPUT_TOKENS,
    };
    const originalFetch = globalThis.fetch;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-layout-overflow-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const restoreEnv = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    };

    try {
        process.env.GEMINI_API_KEY = "nova_test_key";
        process.env.GEMINI_BASE_URL = "https://us.novaiapi.com";
        process.env.GEMINI_FILE_MODEL = "gemini-test-model";
        delete process.env.GEMINI_LAYOUT_MAX_OUTPUT_TOKENS;
        const imagePath = path.join(tmpDir, "page-14.png");
        await sharp({
            create: {
                width: 400,
                height: 800,
                channels: 3,
                background: { r: 255, g: 255, b: 255 },
            },
        }).png().toFile(imagePath);

        let requestCount = 0;
        let firstRequestMaxOutputTokens = 0;
        globalThis.fetch = (async (_url: any, init?: any) => {
            requestCount += 1;
            const body = JSON.parse(String(init?.body || "{}"));
            if (requestCount === 1) {
                firstRequestMaxOutputTokens = Number(body?.generationConfig?.maxOutputTokens || 0);
                return new Response(JSON.stringify({
                    candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "" }] } }],
                }), { status: 200 });
            }
            const objectLabel = body?.contents?.[0]?.parts
                ?.map((part: any) => part?.text)
                .find((text: unknown) => typeof text === "string" && text.startsWith("[OBJECT "));
            const id = String(objectLabel || "[OBJECT unknown]").slice(8, -1);
            const bandNumber = Number(id.slice(id.lastIndexOf("-") + 1)) || 1;
            return new Response(JSON.stringify({
                candidates: [{
                    finishReason: "STOP",
                    content: { parts: [{ text: JSON.stringify({
                        pages: [{
                            id,
                            blocks: [{
                                kind: "paragraph",
                                text: `band ${bandNumber}`,
                                box2d: [100, 50, 900, 950],
                                rotation: 0,
                                readingOrder: 0,
                                translate: true,
                            }],
                        }],
                    }) }] },
                }],
                usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 30, totalTokenCount: 80 },
            }), { status: 200 });
        }) as any;

        const result = await geminiModule.extractLayoutWithGeminiBatch(
            [{ id: "page-14", localPath: imagePath, filename: "page-14.png" }],
            "Return visual layout JSON",
        );
        const page = result["page-14"]!;
        assert.strictEqual(requestCount, 5);
        assert.strictEqual(firstRequestMaxOutputTokens, 8192);
        assert.strictEqual(page.pageNumber, 14);
        assert.deepStrictEqual(page.blocks.map(block => block.text), ["band 1", "band 2", "band 3", "band 4"]);
        assert.ok(page.blocks.every((block, index, blocks) => index === 0 || block.box2d[0] >= blocks[index - 1]!.box2d[0]));
    } finally {
        globalThis.fetch = originalFetch;
        restoreEnv("GEMINI_API_KEY", originalEnv.GEMINI_API_KEY);
        restoreEnv("GEMINI_BASE_URL", originalEnv.GEMINI_BASE_URL);
        restoreEnv("GEMINI_FILE_MODEL", originalEnv.GEMINI_FILE_MODEL);
        restoreEnv("GEMINI_LAYOUT_MAX_OUTPUT_TOKENS", originalEnv.GEMINI_LAYOUT_MAX_OUTPUT_TOKENS);
    }
});

test("scan-heavy PDF reuses structured layout without opening plain OCR recovery", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const originalFetch = globalThis.fetch;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    const originalApiKey = process.env.GEMINI_API_KEY;
    const originalBaseUrl = process.env.GEMINI_BASE_URL;
    const originalModel = process.env.GEMINI_FILE_MODEL;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "structured-layout-source-"));
    const pagePaths = [
        path.join(tmpDir, "page-1.pdf"),
        path.join(tmpDir, "page-2.pdf"),
    ];
    await Promise.all(pagePaths.map((pagePath, index) => fs.writeFile(pagePath, `page-${index + 1}`)));
    let plainOcrCalls = 0;
    let extractionAudit: any = null;

    t.after(async () => {
        globalThis.fetch = originalFetch;
        if (originalProvider === undefined) delete process.env.DOCUMENT_OCR_PROVIDER;
        else process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
        if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = originalApiKey;
        if (originalBaseUrl === undefined) delete process.env.GEMINI_BASE_URL;
        else process.env.GEMINI_BASE_URL = originalBaseUrl;
        if (originalModel === undefined) delete process.env.GEMINI_FILE_MODEL;
        else process.env.GEMINI_FILE_MODEL = originalModel;
        await fs.rm(tmpDir, { recursive: true, force: true });
    });

    process.env.DOCUMENT_OCR_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "layout_test_key";
    process.env.GEMINI_BASE_URL = "https://layout.test";
    process.env.GEMINI_FILE_MODEL = "gemini-test-model";
    globalThis.fetch = (async (_url: any, init?: any) => {
        const body = JSON.parse(String(init?.body || "{}"));
        if (!body?.generationConfig?.responseSchema) {
            plainOcrCalls += 1;
            return new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: "unexpected plain OCR" }] } }],
            }), { status: 200 });
        }
        const objectLabel = body.contents?.[0]?.parts
            ?.map((part: any) => String(part?.text || ""))
            .find((text: string) => text.startsWith("[OBJECT "));
        const pageId = objectLabel?.slice(8, -1) || "page-1";
        const blocks = pageId === "page-1"
            ? [{ kind: "figure", text: "", box2d: [100, 100, 900, 900], rotation: 0, readingOrder: 0, translate: false }]
            : [{ kind: "title", text: "PATENT TITLE", box2d: [50, 100, 120, 900], rotation: 0, readingOrder: 0, translate: true }];
        return new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ pages: [{ id: pageId, blocks }] }) }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
        }), { status: 200 });
    }) as any;

    const service = new DocumentsService(
        {} as any,
        {} as any,
        { isCancellationRequested: async () => false } as any,
    );
    (service as any).getDocumentOcrPrompt = async () => "Transcribe the page";
    (service as any).getDocumentLayoutOcrPrompt = async () => "Return structured page layout";
    (service as any).setProcessingProgress = async () => undefined;
    (service as any).setExactExtractionAudit = async (_docId: string, audit: any) => {
        extractionAudit = audit;
    };

    const result = await (service as any).extractScannedPdfInBatches(
        "doc_layout_source",
        "sample.pdf",
        pagePaths,
        "exact",
        Date.now(),
    );

    assert.strictEqual(plainOcrCalls, 0);
    assert.ok(result?.text.includes("PATENT TITLE"));
    assert.strictEqual(result?.layout?.pages.length, 2);
    assert.deepStrictEqual(extractionAudit?.completedInputIds, ["page-1", "page-2"]);
    assert.strictEqual(extractionAudit?.status, "passed");
});

test("GeminiFile: file upload availability follows inline transport config", async () => {
    const geminiModule = await import("./src/modules/cases/gemini-file");
    const originalTransport = process.env.GEMINI_FILE_TRANSPORT;
    const originalBaseUrl = process.env.GEMINI_BASE_URL;
    const restore = () => {
        if (originalTransport === undefined) delete process.env.GEMINI_FILE_TRANSPORT;
        else process.env.GEMINI_FILE_TRANSPORT = originalTransport;
        if (originalBaseUrl === undefined) delete process.env.GEMINI_BASE_URL;
        else process.env.GEMINI_BASE_URL = originalBaseUrl;
    };

    try {
        process.env.GEMINI_FILE_TRANSPORT = "inline";
        delete process.env.GEMINI_BASE_URL;
        assert.strictEqual(geminiModule.isGeminiFileUploadAvailable(), false);

        process.env.GEMINI_FILE_TRANSPORT = "file";
        assert.strictEqual(geminiModule.isGeminiFileUploadAvailable(), true);

        delete process.env.GEMINI_FILE_TRANSPORT;
        process.env.GEMINI_BASE_URL = "https://us.novaiapi.com";
        assert.strictEqual(geminiModule.isGeminiFileUploadAvailable(), false);
    } finally {
        restore();
    }
});

test("Gemini OCR disables expensive thinking by default and keeps an explicit auto escape hatch", async () => {
    const {
        buildGeminiOcrGenerationConfig,
        getGeminiInlineTimeoutMs,
        getGeminiLayoutTimeoutMs,
    } = await import("./src/modules/cases/gemini-file");
    const original = process.env.GEMINI_OCR_THINKING_BUDGET;
    const originalInlineTimeout = process.env.GEMINI_INLINE_TIMEOUT_MS;
    const originalLayoutTimeout = process.env.GEMINI_LAYOUT_TIMEOUT_MS;
    try {
        delete process.env.GEMINI_OCR_THINKING_BUDGET;
        assert.deepStrictEqual(buildGeminiOcrGenerationConfig().thinkingConfig, { thinkingBudget: 0 });
        process.env.GEMINI_OCR_THINKING_BUDGET = "";
        assert.deepStrictEqual(buildGeminiOcrGenerationConfig().thinkingConfig, { thinkingBudget: 0 });
        process.env.GEMINI_OCR_THINKING_BUDGET = "0";
        assert.deepStrictEqual(buildGeminiOcrGenerationConfig().thinkingConfig, { thinkingBudget: 0 });
        process.env.GEMINI_OCR_THINKING_BUDGET = "auto";
        assert.strictEqual("thinkingConfig" in buildGeminiOcrGenerationConfig(), false);
        process.env.GEMINI_OCR_THINKING_BUDGET = "not-a-number";
        assert.deepStrictEqual(buildGeminiOcrGenerationConfig().thinkingConfig, { thinkingBudget: 0 });
        delete process.env.GEMINI_INLINE_TIMEOUT_MS;
        assert.strictEqual(getGeminiInlineTimeoutMs(), 180_000);
        process.env.GEMINI_INLINE_TIMEOUT_MS = "30000";
        assert.strictEqual(getGeminiInlineTimeoutMs(), 30_000);
        delete process.env.GEMINI_LAYOUT_TIMEOUT_MS;
        assert.strictEqual(getGeminiLayoutTimeoutMs(), 90_000);
        process.env.GEMINI_LAYOUT_TIMEOUT_MS = "75000";
        assert.strictEqual(getGeminiLayoutTimeoutMs(), 75_000);
    } finally {
        if (original === undefined) delete process.env.GEMINI_OCR_THINKING_BUDGET;
        else process.env.GEMINI_OCR_THINKING_BUDGET = original;
        if (originalInlineTimeout === undefined) delete process.env.GEMINI_INLINE_TIMEOUT_MS;
        else process.env.GEMINI_INLINE_TIMEOUT_MS = originalInlineTimeout;
        if (originalLayoutTimeout === undefined) delete process.env.GEMINI_LAYOUT_TIMEOUT_MS;
        else process.env.GEMINI_LAYOUT_TIMEOUT_MS = originalLayoutTimeout;
    }
});

test("ParserRouter: default/exact matrix", async () => {
    const { ParserRouter } = await import("./src/modules/cases/parser-router");

    assert.strictEqual(ParserRouter.resolve(".txt", "default"), "read_text");
    assert.strictEqual(ParserRouter.resolve("sample.md", "default"), "read_text");
    assert.strictEqual(ParserRouter.resolve("sample.docx", "default"), "docx_mammoth");
    assert.strictEqual(ParserRouter.resolve("sample.doc", "default"), "doc_mammoth_or_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.pdf", "default"), "pdf_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.xml", "default"), "xml_native");

    assert.strictEqual(ParserRouter.resolve("sample.txt", "exact"), "read_text");
    assert.strictEqual(ParserRouter.resolve("sample.docx", "exact"), "office_native_with_graphics_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.doc", "exact"), "office_native_with_graphics_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.pdf", "exact"), "pdf_paged_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.png", "exact"), "image_ocr");
    assert.strictEqual(ParserRouter.resolve("sample.pptx", "exact"), "binary_ocr");
});

test("Office native HTML conversion preserves semantic formatting and embedded graphic text", async () => {
    const { mammothHtmlToTranslationText } = await import("./src/modules/cases/documents.service");
    const embedded = new Map([["flowmind-embedded://0", "FIG. 1 authentication flow"]]);
    const text = mammothHtmlToTranslationText([
        "<h2>背景技术</h2>",
        "<p>正文 <u>新增特征</u> K<sub>AF</sub><sup>2</sup></p>",
        "<p><img src=\"flowmind-embedded://0\" /></p>",
        "<table><tr><td>字段</td><td>值</td></tr><tr><td>A</td><td>B</td></tr></table>",
    ].join(""), embedded);

    assert.ok(text.includes("## 背景技术"));
    assert.ok(text.includes("<u>新增特征</u>"));
    assert.ok(text.includes("K<sub>AF</sub><sup>2</sup>"));
    assert.ok(text.includes("FIG. 1 authentication flow"));
    assert.ok(text.includes("| 字段 | 值 |"));
});

test("Office exact extraction reports failed graphic object ids and never falls back to lossy paged OCR", async () => {
    const {
        DocumentsService,
        OfficeGraphicOcrIncompleteError,
    } = await import("./src/modules/cases/documents.service");
    const service = new DocumentsService({} as any, {} as any, {} as any) as any;
    let pagedFallbackCalls = 0;
    service.extractOfficeNativeText = async () => {
        throw new OfficeGraphicOcrIncompleteError([
            { objectId: "graphic-object-3", reason: "primary status=403 quotaFailure=true" },
            { objectId: "graphic-object-8", reason: "fallback status=400" },
        ], 26, 24, {
            version: 1,
            docId: "doc_graphic_failure",
            filename: "sample.docx",
            parseMode: "exact",
            strategy: "office_native_with_graphics_ocr",
            status: "failed",
            inputObjectCount: 26,
            eligibleInputCount: 24,
            completedInputIds: [],
            textDetectedInputIds: [],
            skippedByPolicyInputIds: ["graphic-object-1", "graphic-object-2"],
            failedInputIds: ["graphic-object-3", "graphic-object-8"],
            failures: [
                { inputId: "graphic-object-3", reason: "primary status=403 quotaFailure=true" },
                { inputId: "graphic-object-8", reason: "fallback status=400" },
            ],
            circuitBreakerOpened: true,
            primaryStatus: 403,
            retryable: false,
            sourceCharacterCount: 100,
            checkedAt: new Date().toISOString(),
        });
    };
    service.convertOfficeToPdf = async () => {
        pagedFallbackCalls += 1;
        return "should-not-run.pdf";
    };

    await assert.rejects(
        () => service.extractTextByStrategy("office_native_with_graphics_ocr", {
            docId: "doc_graphic_failure",
            filePath: "sample.docx",
            filename: "sample.docx",
            parseMode: "exact",
        }),
        (error: any) => {
            assert.equal(error?.code, "OFFICE_GRAPHIC_OCR_INCOMPLETE");
            assert.deepEqual(error?.failures?.map((failure: any) => failure.objectId), [
                "graphic-object-3",
                "graphic-object-8",
            ]);
            assert.match(error?.message || "", /failed=2/);
            return true;
        },
    );
    assert.equal(pagedFallbackCalls, 0);
});

test("Document OCR provider: default/explicit/invalid resolution", async () => {
    const { resolveDocumentOcrProvider } = await import("./src/modules/cases/ocr-provider");

    assert.strictEqual(resolveDocumentOcrProvider(undefined), "gemini");
    assert.strictEqual(resolveDocumentOcrProvider("gemini"), "gemini");
    assert.strictEqual(resolveDocumentOcrProvider("ark"), "ark");
    assert.strictEqual(resolveDocumentOcrProvider("invalid-provider"), "gemini");
});

test("Document OCR provider: routes to gemini by default and supports ark switch", async (t) => {
    const providerModule = await import("./src/modules/cases/ocr-provider");

    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalArkBase = process.env.ARK_BASE_URL;
    const originalGeminiKey = process.env.GEMINI_API_KEY;
    const originalGeminiBase = process.env.GEMINI_BASE_URL;
    const originalGeminiTransport = process.env.GEMINI_FILE_TRANSPORT;
    const originalGeminiModel = process.env.GEMINI_FILE_MODEL;

    let arkCalls = 0;
    let geminiCalls = 0;
    process.env.ARK_API_KEY = "ark_test_key";
    process.env.ARK_BASE_URL = "https://ark.test/api/v3";
    process.env.GEMINI_API_KEY = "gemini_test_key";
    process.env.GEMINI_BASE_URL = "https://gemini.test";
    process.env.GEMINI_FILE_TRANSPORT = "inline";
    process.env.GEMINI_FILE_MODEL = "gemini-test-model";

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ocr-provider-route-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const geminiPathA = path.join(tmpDir, "a.pdf");
    const arkPath = path.join(tmpDir, "b.pdf");
    const geminiPathC = path.join(tmpDir, "c.pdf");
    await fs.writeFile(geminiPathA, "pdf-a", "utf-8");
    await fs.writeFile(arkPath, "pdf-b", "utf-8");
    await fs.writeFile(geminiPathC, "pdf-c", "utf-8");

    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);
        if (urlStr.startsWith("https://gemini.test/v1beta/models/gemini-test-model:generateContent") && method === "POST") {
            geminiCalls += 1;
            return new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: "gemini-provider-text" }] } }]
            }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/files" && method === "POST") {
            return new Response(JSON.stringify({ id: `file_provider_${arkCalls + 1}` }), { status: 200 });
        }
        if (urlStr.startsWith("https://ark.test/api/v3/files/file_provider_") && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr === "https://ark.test/api/v3/responses" && method === "POST") {
            arkCalls += 1;
            return new Response(JSON.stringify({ output_text: "ark-provider-text" }), { status: 200 });
        }
        if (urlStr.startsWith("https://ark.test/api/v3/files/file_provider_") && method === "DELETE") {
            return new Response("", { status: 200 });
        }
        return new Response("not found", { status: 404 });
    }) as any;

    try {
        delete process.env.DOCUMENT_OCR_PROVIDER;
        const defaultText = await providerModule.extractTextWithDocumentOcr(geminiPathA, "a.pdf");
        assert.strictEqual(defaultText, "gemini-provider-text");

        process.env.DOCUMENT_OCR_PROVIDER = "ark";
        const arkText = await providerModule.extractTextWithDocumentOcr(arkPath, "b.pdf");
        assert.strictEqual(arkText, "ark-provider-text");

        process.env.DOCUMENT_OCR_PROVIDER = "not-supported";
        const invalidText = await providerModule.extractTextWithDocumentOcr(geminiPathC, "c.pdf");
        assert.strictEqual(invalidText, "gemini-provider-text");

        assert.strictEqual(geminiCalls, 2);
        assert.strictEqual(arkCalls, 1);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.ARK_BASE_URL = originalArkBase;
        process.env.GEMINI_API_KEY = originalGeminiKey;
        process.env.GEMINI_BASE_URL = originalGeminiBase;
        process.env.GEMINI_FILE_TRANSPORT = originalGeminiTransport;
        process.env.GEMINI_FILE_MODEL = originalGeminiModel;
    }
});

test("DocumentsService passes cancellation checks into gemini OCR provider", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const { DocumentProcessingCancelledError } = await import("./src/modules/cases/ark-file");
    const geminiModule = await import("./src/modules/cases/gemini-file");

    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    const originalGemini = (geminiModule as any).extractTextWithGemini;
    process.env.DOCUMENT_OCR_PROVIDER = "gemini";

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-gemini-cancel-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });
    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };
    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
            }
        }
    };

    (geminiModule as any).extractTextWithGemini = async (
        _filePath: string,
        _filename: string,
        _prompt?: string,
        options?: { cancellationCheck?: () => Promise<boolean> }
    ) => {
        const cancelled = await options?.cancellationCheck?.();
        assert.strictEqual(cancelled, true);
        throw new DocumentProcessingCancelledError("cancelled in gemini");
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => true } as any
    );

    try {
        await assert.rejects(
            () => service.processDocumentInternal("doc_cancel", "case_1", storagePath, "sample.pdf", "translation", "default"),
            (err: any) => err instanceof DocumentProcessingCancelledError
        );
        assert.strictEqual(docState.parseStatusByMode.default, "failed");
        assert.match(String(docState.parseErrorByMode.default || ""), /cancel/i);
    } finally {
        (geminiModule as any).extractTextWithGemini = originalGemini;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService.ensureDocumentText: exact mode enqueues parseMode-specific job", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-ensure-exact-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "raw", "utf-8");

    const doc: any = {
        id: "doc_exact_ensure",
        caseId: "case_x",
        filename: "sample.pdf",
        storagePath,
        type: "translation",
        parseStatus: "completed",
        parseStatusByMode: { default: "completed", exact: "pending" },
        parseErrorByMode: {}
    };

    const applyPatch = (target: any, update: any) => {
        if (update?.$set) {
            for (const [key, value] of Object.entries(update.$set)) {
                if (!key.includes(".")) {
                    target[key] = value;
                    continue;
                }
                const [root, leaf] = key.split(".");
                target[root] = target[root] || {};
                target[root][leaf] = value;
            }
        }
        if (update?.$unset) {
            for (const key of Object.keys(update.$unset)) {
                if (!key.includes(".")) {
                    delete target[key];
                    continue;
                }
                const [root, leaf] = key.split(".");
                if (target[root]) delete target[root][leaf];
            }
        }
    };

    const store: any = {
        documents: {
            findOne: async ({ id }: { id: string }) => (id === doc.id ? doc : null),
            updateOne: async (_query: any, update: any) => {
                applyPatch(doc, update);
            }
        }
    };

    let enqueuedJob: any = null;
    const processor: any = {
        addEmbeddingJob: async (job: any) => {
            enqueuedJob = job;
            doc.parseStatusByMode.exact = "processing";
            setTimeout(async () => {
                await fs.writeFile(`${storagePath}.exact.txt`, "exact text", "utf-8");
                doc.parseStatusByMode.exact = "completed";
            }, 20);
        },
        isCancellationRequested: async () => false
    };

    const svc = new DocumentsService(store, {} as any, processor);
    const result = await svc.ensureDocumentText(doc.id, {
        parseMode: "exact",
        maxWaitMs: 2_000,
        pollMs: 10,
        cancelOnTimeout: false
    });

    assert.strictEqual(enqueuedJob?.parseMode, "exact");
    assert.strictEqual(result.text, "exact text");
});

test("DocumentsService.processDocumentInternal: exact docx pipeline prefers native body text", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-docx-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.docx");
    await fs.writeFile(storagePath, "docx-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key === "parseStatus") docState.parseStatus = value;
                        if (key === "parseError") docState.parseError = value;
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key === "parseError") delete docState.parseError;
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).extractOfficeNativeText = async () => [
        "# 背景技术",
        "",
        "正文包含 K<sub>AF</sub>，且没有页眉、行号或页码。",
    ].join("\n");
    (service as any).runCommand = async () => { throw new Error("paged OCR should not run when native extraction succeeds"); };

    await service.processDocumentInternal(
        "doc_exact",
        "case_1",
        storagePath,
        "sample.docx",
        "translation",
        "exact"
    );

    const exactCache = await fs.readFile(`${storagePath}.exact.txt`, "utf-8");
    assert.ok(exactCache.includes("# 背景技术"));
    assert.ok(exactCache.includes("K<sub>AF</sub>"));
    assert.equal(exactCache.includes("<§§FM_PAGE:"), false);
    assert.strictEqual(docState.parseStatusByMode.exact, "completed");
});

test("DocumentsService.processDocumentInternal: exact pdf pipeline uses page-pdf OCR", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";

    let fileUploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);

        if (urlStr.endsWith("/files") && method === "POST") {
            fileUploadCount += 1;
            return new Response(JSON.stringify({ id: `file_pdf_exact_${fileUploadCount}` }), { status: 200 });
        }
        if (/\/files\/file_pdf_exact_\d+$/.test(urlStr) && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr.endsWith("/responses") && method === "POST") {
            const body = JSON.parse(String(init?.body || "{}"));
            const fileId = body?.input?.[0]?.content?.[0]?.file_id;
            return new Response(JSON.stringify({ output_text: `text from ${fileId}` }), { status: 200 });
        }
        if (/\/files\/file_pdf_exact_\d+$/.test(urlStr) && method === "DELETE") {
            return new Response("", { status: 200 });
        }

        return new Response("unexpected call", { status: 500 });
    }) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-pdf-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key === "parseStatus") docState.parseStatus = value;
                        if (key === "parseError") docState.parseError = value;
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key === "parseError") delete docState.parseError;
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command === "soffice") {
            throw new Error("soffice should not be called for exact pdf input");
        }
        if (command === "pdfseparate") {
            const outPattern = args[1]!;
            await fs.writeFile(outPattern.replace("%d", "1"), "p1", "utf-8");
            await fs.writeFile(outPattern.replace("%d", "2"), "p2", "utf-8");
            return;
        }
        throw new Error(`unexpected command: ${command}`);
    };

    try {
        await service.processDocumentInternal(
            "doc_exact_pdf",
            "case_1",
            storagePath,
            "sample.pdf",
            "translation",
            "exact"
        );

        const exactCache = await fs.readFile(`${storagePath}.exact.txt`, "utf-8");
        assert.ok(exactCache.includes("<§§FM_PAGE:1§§>"));
        assert.ok(exactCache.includes("text from file_pdf_exact_1"));
        assert.ok(exactCache.includes("text from file_pdf_exact_2"));
        assert.strictEqual(docState.parseStatusByMode.exact, "completed");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService.processDocumentInternal: exact pdf keeps page order under parallel OCR", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";

    let fileUploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);

        if (urlStr.endsWith("/files") && method === "POST") {
            fileUploadCount += 1;
            return new Response(JSON.stringify({ id: `file_parallel_${fileUploadCount}` }), { status: 200 });
        }
        if (/\/files\/file_parallel_\d+$/.test(urlStr) && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr.endsWith("/responses") && method === "POST") {
            const body = JSON.parse(String(init?.body || "{}"));
            const fileId = body?.input?.[0]?.content?.[0]?.file_id as string;
            const idx = Number.parseInt(fileId.split("_").pop() || "0", 10);
            const delayMs = idx === 1 ? 50 : idx === 2 ? 25 : 0;
            await new Promise(resolve => setTimeout(resolve, delayMs));
            return new Response(JSON.stringify({ output_text: `text from ${fileId}` }), { status: 200 });
        }
        if (/\/files\/file_parallel_\d+$/.test(urlStr) && method === "DELETE") {
            return new Response("", { status: 200 });
        }

        return new Response("unexpected call", { status: 500 });
    }) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-parallel-order-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command !== "pdfseparate") {
            throw new Error(`unexpected command: ${command}`);
        }
        const outPattern = args[1]!;
        await fs.writeFile(outPattern.replace("%d", "1"), "p1", "utf-8");
        await fs.writeFile(outPattern.replace("%d", "2"), "p2", "utf-8");
        await fs.writeFile(outPattern.replace("%d", "3"), "p3", "utf-8");
    };

    try {
        await service.processDocumentInternal(
            "doc_exact_parallel_order",
            "case_1",
            storagePath,
            "sample.pdf",
            "translation",
            "exact"
        );

        const exactCache = await fs.readFile(`${storagePath}.exact.txt`, "utf-8");
        const page1Pos = exactCache.indexOf("<§§FM_PAGE:1§§>");
        const page2Pos = exactCache.indexOf("<§§FM_PAGE:2§§>");
        const page3Pos = exactCache.indexOf("<§§FM_PAGE:3§§>");
        assert.ok(page1Pos >= 0 && page2Pos >= 0 && page3Pos >= 0);
        assert.ok(page1Pos < page2Pos && page2Pos < page3Pos, "page ordering should be stable");
        assert.strictEqual(docState.parseStatusByMode.exact, "completed");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService.processDocumentInternal: exact pdf tolerates partial page OCR failures", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";

    let fileUploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);

        if (urlStr.endsWith("/files") && method === "POST") {
            fileUploadCount += 1;
            return new Response(JSON.stringify({ id: `file_partial_${fileUploadCount}` }), { status: 200 });
        }
        if (/\/files\/file_partial_\d+$/.test(urlStr) && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr.endsWith("/responses") && method === "POST") {
            const body = JSON.parse(String(init?.body || "{}"));
            const fileId = body?.input?.[0]?.content?.[0]?.file_id as string;
            if (fileId.endsWith("_2")) {
                return new Response(JSON.stringify({ error: { message: "mock page failure" } }), { status: 500 });
            }
            return new Response(JSON.stringify({ output_text: `text from ${fileId}` }), { status: 200 });
        }
        if (/\/files\/file_partial_\d+$/.test(urlStr) && method === "DELETE") {
            return new Response("", { status: 200 });
        }

        return new Response("unexpected call", { status: 500 });
    }) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-partial-failure-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command !== "pdfseparate") {
            throw new Error(`unexpected command: ${command}`);
        }
        const outPattern = args[1]!;
        await fs.writeFile(outPattern.replace("%d", "1"), "p1", "utf-8");
        await fs.writeFile(outPattern.replace("%d", "2"), "p2", "utf-8");
        await fs.writeFile(outPattern.replace("%d", "3"), "p3", "utf-8");
    };

    try {
        await service.processDocumentInternal(
            "doc_exact_partial_failure",
            "case_1",
            storagePath,
            "sample.pdf",
            "translation",
            "exact"
        );

        const exactCache = await fs.readFile(`${storagePath}.exact.txt`, "utf-8");
        assert.ok(exactCache.includes("<§§FM_PAGE:2§§>"));
        assert.ok(exactCache.includes("text from file_partial_4"));
        assert.ok(!exactCache.includes("[PAGE_OCR_FAILED]"));
        assert.strictEqual(docState.parseStatusByMode.exact, "completed");
        assert.strictEqual(docState.parseErrorByMode.exact, undefined);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService exact paged OCR blocks a partial document after a terminal page failure", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-terminal-page-failure-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const documentRecord: any = {
        id: "doc_terminal_page_failure",
        filename: "sample.pdf",
        storagePath: path.join(tmpDir, "sample.pdf"),
    };
    let persistedAudit: any = null;
    const store: any = {
        documents: {
            findOne: async () => documentRecord,
            updateOne: async (_query: any, update: any) => {
                persistedAudit = update?.$set?.["extractionAuditByMode.exact"] || persistedAudit;
            },
        },
    };
    const service = new DocumentsService(store, {} as any, { isCancellationRequested: async () => false } as any) as any;
    service.splitPdfToPagePdfs = async () => ["page-1.pdf", "page-2.pdf", "page-3.pdf"];
    service.extractTextWithOcrFallback = async (_path: string, filename: string) => {
        if (filename === "page-2.pdf") {
            throw Object.assign(new Error("quota exhausted"), {
                retryable: false,
                primaryStatus: 403,
            });
        }
        return `text from ${filename}`;
    };

    await assert.rejects(
        () => service.extractPdfByPagedOcr(
            documentRecord.id,
            documentRecord.storagePath,
            "exact",
            documentRecord.filename,
        ),
        (error: any) => {
            assert.equal(error?.code, "PAGED_OCR_INCOMPLETE");
            assert.equal(error?.retryable, false);
            assert.ok(error?.extractionAudit?.failedInputIds.includes("page-2"));
            return true;
        },
    );
    assert.equal(persistedAudit?.status, "failed");
    assert.equal(persistedAudit?.primaryStatus, 403);
    assert.equal(persistedAudit?.circuitBreakerOpened, true);
});

test("DocumentsService.processDocumentInternal: exact pdf ignores invalid existing cache and re-extracts", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";

    let uploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);

        if (urlStr.endsWith("/files") && method === "POST") {
            uploadCount += 1;
            return new Response(JSON.stringify({ id: `file_cache_refresh_${uploadCount}` }), { status: 200 });
        }
        if (/\/files\/file_cache_refresh_\d+$/.test(urlStr) && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr.endsWith("/responses") && method === "POST") {
            return new Response(JSON.stringify({ output_text: "refreshed page text" }), { status: 200 });
        }
        if (/\/files\/file_cache_refresh_\d+$/.test(urlStr) && method === "DELETE") {
            return new Response("", { status: 200 });
        }

        return new Response("unexpected call", { status: 500 });
    }) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-invalid-cache-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");
    await fs.writeFile(`${storagePath}.exact.txt`, "<§§FM_PAGE:1§§>\n[PAGE_OCR_FAILED]", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command !== "pdfseparate") {
            throw new Error(`unexpected command: ${command}`);
        }
        const outPattern = args[1]!;
        await fs.writeFile(outPattern.replace("%d", "1"), "p1", "utf-8");
    };

    try {
        await service.processDocumentInternal(
            "doc_exact_invalid_cache",
            "case_1",
            storagePath,
            "sample.pdf",
            "translation",
            "exact"
        );

        const exactCache = await fs.readFile(`${storagePath}.exact.txt`, "utf-8");
        assert.ok(exactCache.includes("refreshed page text"));
        assert.ok(!exactCache.includes("[PAGE_OCR_FAILED]"));
        assert.strictEqual(docState.parseStatusByMode.exact, "completed");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService.processDocumentInternal: exact pdf fails when all page OCR fails", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const originalFetch = globalThis.fetch;
    const originalArkApiKey = process.env.ARK_API_KEY;
    const originalProvider = process.env.DOCUMENT_OCR_PROVIDER;
    process.env.DOCUMENT_OCR_PROVIDER = "ark";
    process.env.ARK_API_KEY = "ark_test_key";

    let fileUploadCount = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
        const method = init?.method || "GET";
        const urlStr = String(url);

        if (urlStr.endsWith("/files") && method === "POST") {
            fileUploadCount += 1;
            return new Response(JSON.stringify({ id: `file_all_failed_${fileUploadCount}` }), { status: 200 });
        }
        if (/\/files\/file_all_failed_\d+$/.test(urlStr) && method === "GET") {
            return new Response(JSON.stringify({ state: "active" }), { status: 200 });
        }
        if (urlStr.endsWith("/responses") && method === "POST") {
            return new Response(JSON.stringify({ error: { message: "mock every page failure" } }), { status: 500 });
        }
        if (/\/files\/file_all_failed_\d+$/.test(urlStr) && method === "DELETE") {
            return new Response("", { status: 200 });
        }

        return new Response("unexpected call", { status: 500 });
    }) as any;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-all-page-failure-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string, args: string[]) => {
        if (command !== "pdfseparate") {
            throw new Error(`unexpected command: ${command}`);
        }
        const outPattern = args[1]!;
        await fs.writeFile(outPattern.replace("%d", "1"), "p1", "utf-8");
        await fs.writeFile(outPattern.replace("%d", "2"), "p2", "utf-8");
    };

    try {
        await assert.rejects(
            () => service.processDocumentInternal(
                "doc_exact_all_failed",
                "case_1",
                storagePath,
                "sample.pdf",
                "translation",
                "exact"
            ),
            (error: any) => {
                assert.equal(error?.code, "PAGED_OCR_INCOMPLETE");
                assert.deepEqual(error?.extractionAudit?.failedInputIds, ["page-1", "page-2"]);
                return true;
            }
        );

        assert.strictEqual(docState.parseStatusByMode.exact, "failed");
        assert.match(docState.parseErrorByMode.exact, /Paged OCR incomplete: failed=2 pages=2/);
        await assert.rejects(() => fs.readFile(`${storagePath}.exact.txt`, "utf-8"), /ENOENT/);
    } finally {
        globalThis.fetch = originalFetch;
        process.env.ARK_API_KEY = originalArkApiKey;
        process.env.DOCUMENT_OCR_PROVIDER = originalProvider;
    }
});

test("DocumentsService.processDocumentInternal: exact pdf fails when page split yields no files", async (t) => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "doc-exact-empty-pages-"));
    t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const storagePath = path.join(tmpDir, "sample.pdf");
    await fs.writeFile(storagePath, "pdf-bytes", "utf-8");

    const docState: any = {
        parseStatusByMode: { default: "pending", exact: "pending" },
        parseErrorByMode: {}
    };

    const store: any = {
        documents: {
            updateOne: async (_query: any, update: any) => {
                if (update?.$set) {
                    for (const [key, value] of Object.entries(update.$set)) {
                        if (key.startsWith("parseStatusByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseStatusByMode[mode] = value;
                        }
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            docState.parseErrorByMode[mode] = value;
                        }
                    }
                }
                if (update?.$unset) {
                    for (const key of Object.keys(update.$unset)) {
                        if (key.startsWith("parseErrorByMode.")) {
                            const mode = key.split(".")[1];
                            delete docState.parseErrorByMode[mode];
                        }
                    }
                }
            }
        }
    };

    const service = new DocumentsService(
        store,
        { extractDocumentIntelligence: async () => ({}) } as any,
        { isCancellationRequested: async () => false } as any
    );

    (service as any).runCommand = async (command: string) => {
        if (command === "pdfseparate") {
            return;
        }
        throw new Error(`unexpected command: ${command}`);
    };

    await assert.rejects(
        () => service.processDocumentInternal(
            "doc_exact_pdf_empty",
            "case_1",
            storagePath,
            "sample.pdf",
            "translation",
            "exact"
        ),
        /No split PDF pages were produced/
    );
    assert.strictEqual(docState.parseStatusByMode.exact, "failed");
    assert.match(String(docState.parseErrorByMode.exact || ""), /No split PDF pages were produced/);
});

// ─── 14. AgentBus & LegalStreamController Re-attachment ────────────────────────
test("AgentBus & LegalStreamController: SSE stream re-attachment & cache", async (t) => {
    const { createBus, destroyBus, getBus } = await import("./src/stream/agent-bus");

    await t.test("AgentBus collects events in eventCache and clears them", () => {
        const bus = createBus("thread-test-1");
        bus.emit("event", { type: "connected", data: { ts: 100 } });
        bus.emit("event", { type: "reply_chunk", data: { text: "Hello" } });

        const retrieved = getBus("thread-test-1");
        assert.ok(retrieved);
        assert.deepStrictEqual(retrieved.eventCache, [
            { type: "connected", data: { ts: 100 }, id: "thread-test-1_0" },
            { type: "reply_chunk", data: { text: "Hello" }, id: "thread-test-1_1" }
        ]);

        destroyBus("thread-test-1");
        const after = getBus("thread-test-1");
        assert.strictEqual(after, undefined);
    });
});

// ─── 15. Case intelligence persistence ──────────────────────────────────────
test("DocumentsService persists flexible catalog metadata and only verified case fields", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const caseUpdates: any[] = [];
    const documentUpdates: any[] = [];
    const store = {
        cases: {
            findOne: async () => ({ id: "case_1", title: "新建案件", status: "open" }),
            updateOne: async (filter: any, update: any) => {
                caseUpdates.push({ filter, update });
                return { modifiedCount: 1 };
            },
        },
        documents: {
            findOne: async () => ({ id: "doc_oa", caseId: "case_1" }),
            updateOne: async (filter: any, update: any) => {
                documentUpdates.push({ filter, update });
                return { modifiedCount: 1 };
            },
        },
    };
    const agent = {
        extractDocumentIntelligence: async () => ({
            documentKind: "office_action",
            category: "审查意见通知书",
            summary: "第三次审查意见，要求在明确期限内答复。",
            keyContent: ["涉及创造性问题"],
            caseFields: {
                caseNumber: { value: "CN202610000001.2", evidence: "申请号 CN202610000001.2", verified: true },
                caseTitle: { value: "一种案件结构化方法", evidence: "发明名称：一种案件结构化方法", verified: true },
                applicant: { value: "不可靠申请人", evidence: "", verified: true },
                inventor: { value: "张三、李四", evidence: "发明人：张三、李四", verified: true },
                patentAgency: { value: "北京示例知识产权代理有限公司", evidence: "专利代理机构：北京示例知识产权代理有限公司", verified: true },
                patentAgent: { value: "王代理、赵代理", evidence: "代理人：王代理、赵代理", verified: true },
                filingDate: { value: "2026-06-18", evidence: "申请日：2026-06-18", verified: true },
                oaIssueDate: { value: "2026-07-01", evidence: "发文日 2026-07-01", verified: true },
                replyDeadline: { value: "2026-09-01", evidence: "答复截止日 2026-09-01", verified: true },
                examiner: { value: "李审查员", evidence: "审查员 李某", verified: true },
                examinationRound: { value: "第三次审查意见", evidence: "第三次审查意见通知书", verified: true },
            },
            additionalFields: [{ label: "引用文件", value: "D1" }],
            notes: "",
            needsReview: false,
        }),
    };
    const service = new DocumentsService(store as any, agent as any, {} as any);

    await (service as any).extractAndPersistDocumentIntelligence(
        "doc_oa",
        "case_1",
        "第三次审查意见通知书.pdf",
        "oa text",
        "catalog"
    );

    const persistedDocument = documentUpdates.find(item => item.update.$set?.extractedMeta);
    assert.strictEqual(persistedDocument.update.$set.type, "office_action");
    assert.strictEqual(persistedDocument.update.$set.caseNumber, "CN202610000001.2");
    assert.strictEqual(persistedDocument.update.$set.extractedMeta.additionalFields[0].label, "引用文件");
    assert.strictEqual(caseUpdates.length, 1);
    assert.strictEqual(caseUpdates[0].update.$set.title, "一种案件结构化方法");
    assert.strictEqual(caseUpdates[0].update.$set.applicant, undefined);
    assert.strictEqual(caseUpdates[0].update.$set.inventor, "张三、李四");
    assert.strictEqual(caseUpdates[0].update.$set.patentAgency, "北京示例知识产权代理有限公司");
    assert.strictEqual(caseUpdates[0].update.$set.patentAgent, "王代理、赵代理");
    assert.strictEqual(caseUpdates[0].update.$set.filingDate, "2026-06-18");
    assert.strictEqual(caseUpdates[0].update.$set.oaIssueDate, "2026-07-01");
    assert.strictEqual(caseUpdates[0].update.$set.status, "active");
    assert.strictEqual(caseUpdates[0].update.$set.deadlineAt, "2026-09-01T00:00:00.000Z");
});

test("DocumentsService.processDocumentCatalog reruns completed catalogs only when forced", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const store = {
        documents: {
            findOne: async () => ({
                id: "doc_completed",
                catalogStatus: "completed",
                extractedMeta: { category: "contract" },
            }),
            updateOne: async () => ({ modifiedCount: 1 }),
        },
    };
    const service = new DocumentsService(store as any, {} as any, {} as any);
    let extractionCount = 0;
    (service as any).extractCatalogSource = async () => {
        extractionCount += 1;
        return "A meaningful catalog sample with enough text for extraction.";
    };
    (service as any).persistArchivedText = async () => {};
    (service as any).extractAndPersistDocumentIntelligence = async () => {};

    await service.processDocumentCatalog("doc_completed", "case_1", "file.txt", "file.txt");
    assert.strictEqual(extractionCount, 0);

    await service.processDocumentCatalog("doc_completed", "case_1", "file.txt", "file.txt", true);
    assert.strictEqual(extractionCount, 1);
});

test("DocumentsService.processDocumentCatalog never publishes opaque preview metadata and queues full parsing", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const store = {
        documents: {
            findOne: async () => ({ id: "doc_resume", catalogStatus: "pending" }),
            updateOne: async () => ({ modifiedCount: 1 }),
        },
    };
    const service = new DocumentsService(store as any, {} as any, {} as any);
    let intelligenceCount = 0;
    let queued: any[] | null = null;
    (service as any).extractCatalogSource = async () => (
        "[first pages 1-1] 20b6dc4862d572b31HB83di8GVpVwYm7VvyYWOejmfPYNBJn"
    );
    (service as any).persistArchivedText = async () => {};
    (service as any).extractAndPersistDocumentIntelligence = async () => { intelligenceCount += 1; };
    (service as any).queueDocumentProcessing = async (...args: any[]) => { queued = args; };

    await service.processDocumentCatalog("doc_resume", "case_1", "resume.pdf", "resume.pdf");

    assert.strictEqual(intelligenceCount, 0);
    assert.deepStrictEqual(queued, ["doc_resume", "default", { indexForRag: false }]);
});

test("DocumentsService upgrades a confident light catalog to full metadata and preserves reviewed fields", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const document: any = {
        id: "doc_upgrade",
        caseId: "case_1",
        catalogStatus: "completed",
        extractedMeta: {
            schemaVersion: 1,
            sourceScope: "catalog",
            documentKind: "office_action",
            category: "审查意见通知书",
            summary: "轻量摘要",
            keyContent: ["轻量信息"],
            caseFields: {
                caseNumber: { value: "USER-CONFIRMED", evidence: "用户人工核对", verified: true, reviewed: true },
            },
            additionalFields: [],
            citedReferences: [],
            notes: "",
            needsReview: false,
            extractedAt: "2026-07-14T00:00:00.000Z",
        },
    };
    const updates: any[] = [];
    const store = {
        documents: {
            findOne: async () => document,
            updateOne: async (_filter: any, update: any) => { updates.push(update); return { modifiedCount: 1 }; },
        },
        cases: { findOne: async () => null },
    };
    let calls = 0;
    const agent = {
        extractDocumentIntelligence: async () => {
            calls += 1;
            return {
                documentKind: "office_action",
                category: "第三次审查意见通知书",
                summary: "全文摘要",
                keyContent: ["全文信息"],
                caseFields: {
                    caseNumber: { value: "MODEL-VALUE", evidence: "申请号 MODEL-VALUE", verified: true },
                },
                citedReferences: [{ label: "D1", publicationNumber: "CN100000A", relatedClaims: ["1"] }],
                additionalFields: [],
                workflowSignal: { value: "oa_pending", evidence: "第三次审查意见通知书", verified: true },
                confidence: 0.98,
                needsReview: false,
            };
        },
    };
    const service = new DocumentsService(store as any, agent as any, {} as any);

    await (service as any).extractAndPersistDocumentIntelligence("doc_upgrade", "case_1", "oa.pdf", "full text", "full");

    assert.strictEqual(calls, 1);
    const persisted = updates.find(update => update.$set?.extractedMeta)?.$set.extractedMeta;
    assert.strictEqual(persisted.sourceScope, "full");
    assert.strictEqual(persisted.summary, "全文摘要");
    assert.strictEqual(persisted.caseFields.caseNumber.value, "USER-CONFIRMED");
    assert.strictEqual(persisted.citedReferences[0].publicationNumber, "CN100000A");
});

test("DocumentsService.reviewDocumentCatalog persists human evidence and fills placeholder case fields", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const document: any = {
        id: "doc_review",
        caseId: "case_temp",
        workspaceCaseId: "case_1",
        lawyerId: "lawyer_1",
        extractedMeta: {
            schemaVersion: 1,
            sourceScope: "catalog",
            documentKind: "office_action",
            category: "待核对文件",
            summary: "扫描件信息不清晰",
            keyContent: [],
            caseFields: {},
            additionalFields: [],
            notes: "",
            needsReview: true,
            extractedAt: "2026-07-14T00:00:00.000Z",
        },
    };
    const documentUpdates: any[] = [];
    const caseUpdates: any[] = [];
    const store = {
        documents: {
            findOne: async (filter: any) => filter.id === document.id && (!filter.lawyerId || filter.lawyerId === document.lawyerId) ? document : null,
            updateOne: async (_filter: any, update: any) => { documentUpdates.push(update); return { modifiedCount: 1 }; },
        },
        cases: {
            findOne: async () => ({ id: "case_1", title: "新建案件", status: "open" }),
            updateOne: async (_filter: any, update: any) => { caseUpdates.push(update); return { modifiedCount: 1 }; },
        },
    };
    const service = new DocumentsService(store as any, {} as any, {} as any);

    const result = await service.reviewDocumentCatalog("doc_review", "lawyer_1", {
        category: "审查意见通知书",
        summary: "用户已核对首页字段",
        caseFields: {
            caseNumber: "CN202610000001.2",
            caseTitle: "一种可靠的文件归档方法",
            applicant: "示例申请人",
            inventor: "发明人甲、发明人乙",
            patentAgency: "示例专利代理机构",
            patentAgent: "代理人甲",
            filingDate: "2026-06-18",
            replyDeadline: "2026-09-30",
        },
    });

    assert.strictEqual(result.extractedMeta.needsReview, false);
    assert.strictEqual(result.extractedMeta.caseFields.caseNumber?.reviewed, true);
    assert.strictEqual(documentUpdates[0].$set.reviewStatus, "approved");
    assert.strictEqual(caseUpdates[0].$set.patentNo, "CN202610000001.2");
    assert.strictEqual(caseUpdates[0].$set.title, "一种可靠的文件归档方法");
    assert.strictEqual(caseUpdates[0].$set.applicant, "示例申请人");
    assert.strictEqual(caseUpdates[0].$set.inventor, "发明人甲、发明人乙");
    assert.strictEqual(caseUpdates[0].$set.patentAgency, "示例专利代理机构");
    assert.strictEqual(caseUpdates[0].$set.patentAgent, "代理人甲");
    assert.strictEqual(caseUpdates[0].$set.filingDate, "2026-06-18");
    assert.strictEqual(caseUpdates[0].$set.deadlineAt, "2026-09-30T00:00:00.000Z");
});

test("DocumentsService.queueDocumentProcessing retries failed deep jobs against the filed case", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const updates: any[] = [];
    const jobs: any[] = [];
    const removed: any[] = [];
    const store = {
        fileRegistry: {
            updateMany: async () => ({ modifiedCount: 1 }),
        },
        documents: {
            findOne: async () => ({
                id: "doc_retry_deep",
                caseId: "temp_case",
                workspaceCaseId: "case_filed",
                filename: "sample.txt",
                type: "document",
                storagePath: "Z:/definitely-missing/sample.txt",
                parseStatus: "failed",
                parseStatusByMode: { default: "failed" },
            }),
            updateOne: async (_filter: any, update: any) => { updates.push(update); return { modifiedCount: 1 }; },
        },
    };
    const processor = {
        removeQueuedJob: async (...args: any[]) => { removed.push(args); },
        addEmbeddingJob: async (job: any) => { jobs.push(job); },
    };
    const service = new DocumentsService(store as any, {} as any, processor as any);

    await service.queueDocumentProcessing("doc_retry_deep", "default", { indexForRag: true });

    assert.deepStrictEqual(removed[0], ["doc_retry_deep", "default"]);
    assert.strictEqual(jobs[0].caseId, "case_filed");
    assert.strictEqual(jobs[0].indexForRag, true);
    assert.ok(updates.some(update => update.$set?.deepRequestedAt));
});

test("DocumentsService.queueDocumentProcessing indexes an existing text cache on deep request", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "flowmind-deep-cache-"));
    const storagePath = path.join(tempDir, "sample.txt");
    const document = {
        id: "doc_cached_deep",
        caseId: "case_cached",
        lawyerId: "user_cached",
        filename: "sample.txt",
        type: "document",
        storagePath,
        parseStatus: "completed",
        parseStatusByMode: { default: "completed" },
    } as any;
    const jobs: any[] = [];
    const updates: any[] = [];
    try {
        await fs.writeFile(`${storagePath}.txt`, "This complete cached document should still be indexed.", "utf8");
        const store = {
            fileRegistry: { updateMany: async () => ({ modifiedCount: 1 }) },
            documents: {
                findOne: async () => document,
                updateOne: async (_filter: any, update: any) => {
                    updates.push(update);
                    if (update.$set) Object.assign(document, update.$set);
                    return { modifiedCount: 1 };
                },
            },
        };
        const processor = { addEmbeddingJob: async (job: any) => { jobs.push(job); } };
        const service = new DocumentsService(store as any, {} as any, processor as any);

        await service.queueDocumentProcessing(document.id, "default", { indexForRag: true });

        assert.strictEqual(jobs.length, 1);
        assert.strictEqual(jobs[0].indexForRag, true);
        assert.strictEqual(document.ragStatus, "pending");
        assert.ok(updates.some(update => update.$set?.deepRequestedAt));
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test("DocumentsService.ensureDocumentText returns available text and schedules the first on-demand index", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");
    const store = {
        documents: {
            findOne: async () => ({
                id: "doc_agent_read",
                filename: "agent-source.txt",
                ragStatus: "not_indexed",
            }),
        },
    };
    const service = new DocumentsService(store as any, {} as any, {} as any);
    const queued: any[] = [];
    (service as any).readBestAvailableText = async () => ({ text: "Immediately available full text", sourceParseMode: "default" });
    (service as any).queueDocumentProcessing = async (...args: any[]) => { queued.push(args); };

    const result = await service.ensureDocumentText("doc_agent_read", { parseMode: "default", indexForRag: true });

    assert.strictEqual(result.text, "Immediately available full text");
    assert.deepStrictEqual(queued, [["doc_agent_read", "default", { indexForRag: true }]]);
});

test("CasesService creates a case-less chat session and promotes it exactly when requested", async () => {
    const { CasesService } = await import("./src/modules/cases/cases.service");
    const sessions = new Map<string, any>();
    const cases = new Map<string, any>();
    const store: any = {
        sessions: {
            insertOne: async (session: any) => { sessions.set(session.id, { ...session }); },
            findOne: async ({ id, lawyerId }: any) => {
                const session = sessions.get(id);
                return session?.lawyerId === lawyerId ? session : null;
            },
            updateOne: async ({ id, lawyerId }: any, update: any) => {
                const session = sessions.get(id);
                if (!session || session.lawyerId !== lawyerId || session.caseId) return { modifiedCount: 0 };
                Object.assign(session, update.$set ?? {});
                return { modifiedCount: 1 };
            },
        },
        cases: {
            insertOne: async (caseItem: any) => { cases.set(caseItem.id, { ...caseItem }); },
            deleteOne: async ({ id }: any) => { cases.delete(id); },
        },
    };
    const service = new CasesService(store);

    const session = await service.createSession(undefined, "lawyer_1", "普通问答", "thread_1");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(session, "caseId"), false);
    assert.strictEqual(cases.size, 0);

    const promoted = await service.promoteSessionToCase(session.id, "org_1", "lawyer_1", "自动建立的案件");
    assert.strictEqual(cases.size, 1);
    assert.strictEqual(sessions.get(session.id).caseId, promoted.id);
    assert.strictEqual(promoted.title, "自动建立的案件");
});

test("CasesService derives timeline events and tasks from persisted case activity", async () => {
    const { CasesService } = await import("./src/modules/cases/cases.service");
    const cursor = (items: any[]) => ({
        sort: () => ({ limit: () => ({ toArray: async () => items }) }),
        project: () => ({ toArray: async () => items }),
    });
    const store: any = {
        cases: {
            find: () => cursor([{
                id: "case_dynamic",
                orgId: "org_1",
                lawyerId: "lawyer_1",
                title: "动态案件",
                status: "open",
                createdAt: "2026-07-01T00:00:00.000Z",
                updatedAt: "2026-07-15T00:00:00.000Z",
            }]),
        },
        documents: {
            find: () => cursor([{
                id: "doc_1",
                caseId: "case_dynamic",
                filename: "source.pdf",
                catalogStatus: "completed",
                uploadedAt: "2026-07-02T00:00:00.000Z",
                catalogUpdatedAt: "2026-07-03T00:00:00.000Z",
            }]),
        },
        sessions: {
            find: () => cursor([{
                id: "session_1",
                caseId: "case_dynamic",
                threadId: "thread_running",
                title: "核对技术方案",
                createdAt: "2026-07-04T00:00:00.000Z",
                updatedAt: "2026-07-15T00:00:00.000Z",
            }]),
        },
        activeStreams: {
            find: () => cursor([{ threadId: "thread_running" }]),
        },
        caseArtifacts: {
            find: () => cursor([{
                id: "artifact_1",
                caseId: "case_dynamic",
                title: "对照分析表",
                createdAt: "2026-07-14T00:00:00.000Z",
            }]),
        },
    };
    const service = new CasesService(store);

    const [caseItem] = await service.listCases("org_1", "lawyer_1");
    assert.strictEqual(caseItem.caseStage, "processing");
    assert.ok(caseItem.timelineEvents.some((event: any) => event.label === "已生成 对照分析表"));
    assert.ok(caseItem.workflowTasks.some((task: any) => task.label === "核对技术方案" && task.status === "running"));
    assert.ok(!caseItem.workflowTasks.some((task: any) => task.label === "接收 OA 通知"));
});

test("CasesService stores Canvas VFS outside the message and lazy-loads it by reference", async () => {
    const { CasesService } = await import("./src/modules/cases/cases.service");
    const messages = new Map<string, any>();
    const payloads = new Map<string, any>();
    const session = { id: "session_canvas", caseId: "case_canvas", lawyerId: "lawyer_1", title: "Canvas", updatedAt: "" };
    const applySet = (target: any, set: Record<string, any>) => {
        for (const [key, value] of Object.entries(set || {})) {
            if (key === "metadata.canvasPayloadId") {
                target.metadata = { ...(target.metadata || {}), canvasPayloadId: value };
            } else target[key] = value;
        }
    };
    const store: any = {
        sessions: {
            findOne: async (filter: any) => filter.id === session.id ? session : null,
            updateOne: async (_filter: any, update: any) => { applySet(session, update.$set); },
        },
        cases: { updateOne: async () => ({ modifiedCount: 1 }) },
        messages: {
            insertOne: async (message: any) => { messages.set(message.id, { ...message }); },
            findOne: async (filter: any) => Array.from(messages.values()).find(message =>
                (!filter.id || message.id === filter.id)
                && (!filter.sessionId || message.sessionId === filter.sessionId)
                && (!filter.role || message.role === filter.role)
            ) || null,
            find: () => ({ sort: () => ({ toArray: async () => Array.from(messages.values()) }) }),
            updateOne: async (filter: any, update: any) => {
                const message = messages.get(filter.id);
                if (message) applySet(message, update.$set);
            },
        },
        canvasPayloads: {
            updateOne: async (filter: any, update: any) => {
                const current = Array.from(payloads.values()).find(item => item.messageId === filter.messageId) || {};
                const next = { ...current, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
                payloads.set(next.id, next);
            },
            findOne: async (filter: any) => Array.from(payloads.values()).find(item =>
                (!filter.id || item.id === filter.id)
                && (!filter.messageId || item.messageId === filter.messageId)
                && (!filter.sessionId || item.sessionId === filter.sessionId)
            ) || null,
            deleteMany: async () => ({ deletedCount: 0 }),
        },
        caseArtifacts: {
            updateOne: async () => ({ modifiedCount: 1 }),
            deleteMany: async () => ({ deletedCount: 0 }),
        },
    };
    const service = new CasesService(store);
    const files = {
        "draft.txt": "# Authentication Method\n\nTranslated body.",
        "segments.json": JSON.stringify([{ id: "seg_0001", order: 0, type: "heading", source: "认证方法" }]),
        "draft_segments.json": JSON.stringify({ seg_0001: { target: "Authentication Method" } }),
    };
    const encoded = Buffer.from(JSON.stringify(files), "utf8").toString("base64");
    const saved = await service.saveMessage(
        session.id,
        "assistant",
        `完成\n\n__DRAFT_READY__\n__INTENT__:translation\n__VFS_FILES__:${encoded}\n\n${files["draft.txt"]}`,
    );

    assert.ok(saved.content.includes("__VFS_REF__:canvas_"));
    assert.ok(!saved.content.includes("__VFS_FILES__:"));
    const history = await service.getMessages(session.id);
    assert.ok(!history[0].content.includes(encoded));
    const payload = await service.getCanvasPayload(session.id, saved.id);
    assert.deepStrictEqual(payload.files, {
        "segments.json": files["segments.json"],
        "draft_segments.json": files["draft_segments.json"],
    });
});

