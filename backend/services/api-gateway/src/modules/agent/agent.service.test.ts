import { strict as assert } from "node:assert";
import { test } from "node:test";

import { Subject } from "rxjs";

import { AgentClientService, resolveDocumentVisionFallbackTimeoutMs } from "./agent.service";

test("unsubscribing a legal stream settles its promise and ignores late events", async () => {
  const events: unknown[] = [];
  const source = new Subject<any>();
  const service = new AgentClientService();
  (service as any).client = { send: () => source.asObservable() };
  const bus = {
    emit: (_name: string, event: unknown) => events.push(event),
    emit_status: () => {},
    emit_done: () => {},
  };

  const stream = service.streamLegalRequest("thread_test", "test", {}, bus);
  stream.unsubscribe();
  await Promise.race([
    stream.promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("cancelled stream did not settle")), 100)),
  ]);

  source.next({ type: "reply_chunk", data: { text: "late" } });
  assert.equal(events.length, 0);
});

test("vision OCR fallback uses a bounded stop-loss timeout", () => {
  assert.equal(resolveDocumentVisionFallbackTimeoutMs(), 90_000);
  assert.equal(resolveDocumentVisionFallbackTimeoutMs("45000"), 45_000);
  assert.equal(resolveDocumentVisionFallbackTimeoutMs("300000"), 120_000);
  assert.equal(resolveDocumentVisionFallbackTimeoutMs("invalid"), 90_000);
});
