import * as assert from "node:assert/strict";
import { test } from "node:test";
import { shouldQueueEmbeddingForUpload } from "./document-indexing-decision";

test("agent_read never queues embedding from upload alone", () => {
    assert.equal(
        shouldQueueEmbeddingForUpload({
            intent: "agent_read",
            hasCachedDefaultText: false,
            latestStatus: "pending",
            ragStatus: "not_indexed"
        }),
        false
    );
});

test("vectorize queues when text is cached but RAG is not indexed", () => {
    assert.equal(
        shouldQueueEmbeddingForUpload({
            intent: "vectorize",
            hasCachedDefaultText: true,
            latestStatus: "completed",
            ragStatus: "not_indexed"
        }),
        true
    );
});

test("vectorize skips already indexed duplicate uploads", () => {
    assert.equal(
        shouldQueueEmbeddingForUpload({
            intent: "vectorize",
            hasCachedDefaultText: true,
            latestStatus: "completed",
            ragStatus: "indexed"
        }),
        false
    );
});

test("vectorize does not double-queue while processing", () => {
    assert.equal(
        shouldQueueEmbeddingForUpload({
            intent: "vectorize",
            hasCachedDefaultText: true,
            latestStatus: "processing",
            ragStatus: "not_indexed"
        }),
        false
    );
});
