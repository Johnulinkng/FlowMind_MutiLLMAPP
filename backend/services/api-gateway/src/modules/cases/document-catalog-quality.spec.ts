import assert = require("node:assert");
import test = require("node:test");
import { documentCatalogQuality, preferWorkspaceDocument } from "./document-catalog-quality";

test("workspace document selection prefers usable full intelligence over a newer stale catalog", () => {
    const full = {
        catalogStatus: "completed",
        catalogUpdatedAt: "2026-07-20T02:00:00.000Z",
        parseStatus: "completed",
        extractedMeta: {
            sourceScope: "full" as const,
            summary: "Candidate resume with education, work experience, and Agent engineering projects.",
            keyContent: ["Education", "Work experience", "Multi-Agent project"],
            confidence: 0.92,
            needsReview: false,
        },
    };
    const stale = {
        catalogStatus: "completed",
        catalogUpdatedAt: "2026-07-20T03:00:00.000Z",
        parseStatus: "pending",
        extractedMeta: {
            sourceScope: "catalog" as const,
            summary: "Unreadable file.",
            keyContent: [],
            confidence: 0.1,
            needsReview: true,
        },
    };

    assert.ok(documentCatalogQuality(full) > documentCatalogQuality(stale));
    assert.equal(preferWorkspaceDocument(full, stale), true);
    assert.equal(preferWorkspaceDocument(stale, full), false);
});

test("workspace document selection uses catalog freshness only after quality ties", () => {
    const older = {
        catalogStatus: "completed",
        catalogUpdatedAt: "2026-07-20T02:00:00.000Z",
        extractedMeta: { sourceScope: "catalog" as const, summary: "Summary", keyContent: [], needsReview: false },
    };
    const newer = { ...older, catalogUpdatedAt: "2026-07-20T03:00:00.000Z" };
    assert.equal(preferWorkspaceDocument(newer, older), true);
});
