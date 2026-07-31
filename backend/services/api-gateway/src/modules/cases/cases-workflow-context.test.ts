import test = require("node:test");
import assert = require("node:assert");
import { mergeSessionWorkflowContext } from "./cases.service";

test("completed translation clears stale active intent while retaining Canvas identity", () => {
    const merged = mergeSessionWorkflowContext(
        {
            activeIntent: "translation",
            lastIntent: "translation",
            canvasIntent: "translation",
            artifactTitles: ["电池专利"],
            updatedAt: "2026-07-31T00:00:00.000Z",
        },
        {
            activeIntent: null,
            lastIntent: "translation",
            canvasIntent: "translation",
        },
        "2026-07-31T01:00:00.000Z",
    );

    assert.equal(merged.activeIntent, undefined);
    assert.equal(merged.lastIntent, "translation");
    assert.equal(merged.canvasIntent, "translation");
    assert.deepEqual(merged.artifactTitles, ["电池专利"]);
    assert.equal(merged.updatedAt, "2026-07-31T01:00:00.000Z");
});
