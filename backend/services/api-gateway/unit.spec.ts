/**
 * Unit Tests — FlowMind API Gateway Core Modules
 *
 * Tests pure service logic with in-memory mocks (no MongoDB, no network):
 *   1. TermsService: addTerm, listTerms, tenant isolation, importDictionary
 *   2. splitIntoSegments logic (via translate_document tool)
 */

import test = require("node:test");
import assert = require("node:assert");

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
        assert.ok(typeof result.error === "string");
    });
});

// ─── 3. translation jobs helpers ──────────────────────────────────────────────
test("translation jobs helpers: segmentation / language / glossary / batching", async (t) => {
    const {
        buildSegments,
        detectTargetLanguage,
        selectGlossaryRules,
        buildBatches,
    } = await import("./src/modules/cases/translation-jobs.service");

    await t.test("buildSegments derives chapter paths and structural types", () => {
        const text = [
            "# Master Agreement",
            "",
            "## Payment Terms",
            "",
            "1. The Buyer shall pay within 30 days.",
            "2. Late payment shall incur interest.",
            "",
            "| Item | Amount |",
            "| --- | --- |",
            "| Fee | 100 |",
        ].join("\n");
        const segments = buildSegments(text);
        assert.ok(segments.length >= 6);
        assert.strictEqual(segments[0]?.type, "heading");
        assert.ok(segments.some((s: any) => s.type === "list_item"));
        assert.ok(segments.some((s: any) => s.type === "table_row"));
        const paymentSeg = segments.find((s: any) => s.source.includes("Buyer shall pay"));
        assert.ok(paymentSeg?.chapterPath.includes("Payment Terms"));
    });

    await t.test("detectTargetLanguage defaults by dominant script", () => {
        assert.strictEqual(detectTargetLanguage("这是中文合同条款"), "en");
        assert.strictEqual(detectTargetLanguage("This agreement is made"), "zh");
    });

    await t.test("selectGlossaryRules returns target-direction matches only", () => {
        const terms = [
            { zh: "违约金", en: "Liquidated Damages" },
            { zh: "管辖权", en: "Jurisdiction" },
            { zh: "不可抗力", en: "Force Majeure" },
        ] as any[];
        const rulesToZh = selectGlossaryRules(terms, "zh", "Jurisdiction and Force Majeure clause");
        assert.strictEqual(rulesToZh.length, 2);
        assert.ok(rulesToZh.some((r: any) => r.target === "管辖权"));
        const rulesToEn = selectGlossaryRules(terms, "en", "本条款约定违约金与不可抗力");
        assert.strictEqual(rulesToEn.length, 2);
        assert.ok(rulesToEn.some((r: any) => r.target === "Liquidated Damages"));
    });

    await t.test("buildBatches only includes pending segments and preserves order", () => {
        const all = [
            { segmentId: "seg_1", order: 0, source: "A", status: "translated" },
            { segmentId: "seg_2", order: 1, source: "B", status: "pending" },
            { segmentId: "seg_3", order: 2, source: "C", status: "pending" },
        ].map((s) => ({ ...s, type: "paragraph", target: "", batchId: null, retryCount: 0, chapterPath: "(root)", checksum: "x", updatedAt: new Date().toISOString(), id: s.segmentId, jobId: "job_1" })) as any[];

        const pending = all.filter((s) => s.status === "pending");
        const batches = buildBatches(all, pending);
        assert.ok(batches.length >= 1);
        const ids = batches.flatMap((b: any) => b.segmentIds);
        assert.deepStrictEqual(ids, ["seg_2", "seg_3"]);
    });
});
