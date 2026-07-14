import { strict as assert } from "node:assert";
import { test } from "node:test";

import { Subject } from "rxjs";

import { AgentClientService } from "./agent.service";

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
