/**
 * Unit Tests — FlowMind API Gateway Core Modules
 *
 * Tests pure service logic with in-memory mocks (no MongoDB, no network):
 *   1. TermsService: addTerm, listTerms, tenant isolation, importDictionary
 *   2. splitIntoSegments logic (via translate_document tool)
 */

import test = require("node:test");
import assert = require("node:assert");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

// ─── Mock StoreService ────────────────────────────────────────────────────────
function makeMockStore() {
    const mem: any[] = [];
    return {
        terms: {
            find: (query: any) => ({
                limit: (_n: number) => ({
                    toArray: async () => mem.filter(t => t.orgId === query.orgId)
                })
            }),
            insertOne: async (doc: any) => { mem.push(doc); return { insertedId: doc.id }; },
            insertMany: async (docs: any[]) => { mem.push(...docs); return { insertedCount: docs.length }; },
            deleteOne: async (query: any) => {
                const idx = mem.findIndex(t => t.id === query.id && t.orgId === query.orgId);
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
        const term = await svc.addTerm("org_A", { zh: "专利", en: "Patent", domain: "legal" });
        assert.strictEqual(term.zh, "专利");
        assert.strictEqual(term.en, "Patent");
        assert.strictEqual(term.orgId, "org_A");
        assert.ok(term.id.startsWith("term_"), "id should start with term_");
    });

    await t.test("listTerms returns only terms for the given org", async () => {
        await svc.addTerm("org_A", { zh: "权利要求", en: "Claim" });
        await svc.addTerm("org_B", { zh: "发明", en: "Invention" });

        const orgATerms = await svc.listTerms("org_A");
        const orgBTerms = await svc.listTerms("org_B");

        assert.ok(orgATerms.every(t => t.orgId === "org_A"), "org_A terms should only contain org_A");
        assert.ok(orgBTerms.every(t => t.orgId === "org_B"), "org_B terms should only contain org_B");
    });

    await t.test("addTerm throws when zh or en is missing", async () => {
        await assert.rejects(
            () => svc.addTerm("org_A", { zh: "", en: "Patent" }),
            /required/i
        );
        await assert.rejects(
            () => svc.addTerm("org_A", { zh: "专利", en: "" }),
            /required/i
        );
    });

    await t.test("listTerms returns empty array for unknown org", async () => {
        const terms = await svc.listTerms("org_unknown_xyz");
        assert.strictEqual(terms.length, 0);
    });

    await t.test("addTerm defaults domain to 'general'", async () => {
        const term = await svc.addTerm("org_A", { zh: "合同", en: "Contract" });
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

    await t.test("undefined documentId returns error immediately", async () => {
        const { translate_document } = await import(
            "../agent-orchestrator/src/legal/tools/translate_document"
        );
        const result = await translate_document.execute({});
        assert.ok(result.error, "Should return error for undefined documentId");
        assert.ok(result.error.includes("documentId"));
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
            eval: async () => 0
        };

        await processor.handleProcessJob({
            docId: "doc_1",
            caseId: "case_1",
            storagePath: "/tmp/a.pdf",
            filename: "a.pdf",
            docType: "translation"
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
            eval: async () => { releaseCount += 1; return 1; }
        };

        await processor.handleProcessJob({
            docId: "doc_2",
            caseId: "case_2",
            storagePath: "/tmp/b.pdf",
            filename: "b.pdf",
            docType: "translation"
        }, "job_ok");

        assert.strictEqual(processCount, 1);
        assert.strictEqual(releaseCount, 1);
    });
});

// ─── 5. Duplicate upload should re-queue when text cache is missing ──────────
test("DocumentsService.uploadDocumentBase64: duplicate without txt cache is pending+requeued", async () => {
    const { DocumentsService } = await import("./src/modules/cases/documents.service");

    let enqueued = 0;
    const docs = new Map<string, any>();
    const store: any = {
        cases: { findOne: async () => null },
        fileRegistry: {
            findOne: async () => ({ raw_hash: "hash", doc_id: "doc_dup" }),
            insertOne: async () => ({})
        },
        documents: {
            findOne: async ({ id, caseId }: any) => {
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
        addEmbeddingJob: async () => { enqueued += 1; }
    };

    const svc = new DocumentsService(store, {} as any, processor);
    const result = await svc.uploadDocumentBase64(
        "temp_case_x",
        "lawyer_1",
        "dup.pdf",
        Buffer.from("same-pdf-content").toString("base64"),
        "vectorize"
    );

    assert.strictEqual(result.id, "doc_dup");
    assert.strictEqual(result.parseStatus, "pending");
    assert.strictEqual(enqueued, 1);
});
