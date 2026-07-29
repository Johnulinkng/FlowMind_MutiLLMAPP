import assert = require("node:assert/strict");
import { test } from "node:test";
import { AsyncConcurrencyLimiter } from "./async-concurrency-limiter";

test("limits active work and releases queued operations in FIFO order", async () => {
    const limiter = new AsyncConcurrencyLimiter(2);
    const releases: Array<() => void> = [];
    const started: number[] = [];
    let active = 0;
    let maximumActive = 0;

    const operations = [0, 1, 2, 3].map(index => limiter.run(async () => {
        started.push(index);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise<void>(resolve => releases.push(resolve));
        active -= 1;
    }));

    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(started, [0, 1]);
    assert.deepEqual(limiter.snapshot(), { active: 2, queued: 2, limit: 2 });

    releases.shift()?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(started, [0, 1, 2]);

    releases.shift()?.();
    releases.shift()?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    releases.shift()?.();
    await Promise.all(operations);

    assert.equal(maximumActive, 2);
    assert.deepEqual(started, [0, 1, 2, 3]);
    assert.deepEqual(limiter.snapshot(), { active: 0, queued: 0, limit: 2 });
});

test("releases a slot when an operation fails", async () => {
    const limiter = new AsyncConcurrencyLimiter(1);
    await assert.rejects(
        limiter.run(async () => {
            throw new Error("provider failed");
        }),
        /provider failed/,
    );

    const result = await limiter.run(async () => "recovered");
    assert.equal(result, "recovered");
    assert.equal(limiter.snapshot().active, 0);
});
