// The inbox on its own: persisted before handling, provider retries ignored, one run at a time per sender, quick
// events batched, interrupted runs recovered, failures retried then given up. The text channel on top is in
// channels/sms.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteStore } from "../adapters/sqlite-store.ts";
import { InboxWorker, type InboundEvent, type InboxHandler } from "./inbox.ts";

const sms = (providerId: string, sender = "+447700900001", text = "hi") => ({ channel: "sms" as const, providerId, sender, text });

function worker(handle: InboxHandler, o: { batchMs?: number; store?: SqliteStore; maxAttempts?: number } = {}) {
  const store = o.store ?? new SqliteStore(":memory:");
  const w = new InboxWorker({ store, handle, batchMs: { sms: o.batchMs ?? 0 }, retryMs: 5, maxAttempts: o.maxAttempts, log: () => {} });
  return { store, w };
}

test("an event is saved before it is handled, and a provider's retry of it is ignored", async () => {
  const runs: InboundEvent[][] = [];
  const { store, w } = worker(async (_c, _s, events) => { runs.push(events); });
  const first = w.receive(sms("SM1"));
  assert.equal(store.getInbound(first.id!)!.status, "pending", "on disk before any handler ran");
  const retry = w.receive(sms("SM1"));
  assert.equal(retry.duplicate, true);
  await first.done;
  await w.idle();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].length, 1);
  assert.equal(store.getInbound(first.id!)!.status, "done");
});

test("events a sender sends inside the window are handled together, once", async () => {
  const runs: string[][] = [];
  const { w } = worker(async (_c, _s, events) => { runs.push(events.map((e) => e.text)); }, { batchMs: 40 });
  w.receive(sms("a", undefined, "Hi"));
  w.receive(sms("b", undefined, "is the garage open Saturday?"));
  await w.idle();
  assert.deepEqual(runs, [["Hi", "is the garage open Saturday?"]]);
});

test("one run at a time per sender; different senders run side by side", async () => {
  let running = 0, most = 0, together = 0;
  const active = new Set<string>();
  const { w } = worker(async (_c, sender) => {
    running++; most = Math.max(most, running);
    if (active.size) together++;
    assert.ok(!active.has(sender), "a sender never has two runs at once");
    active.add(sender);
    await new Promise((r) => setTimeout(r, 20));
    active.delete(sender);
    running--;
  });
  w.receive(sms("1", "+447700900001"));
  w.receive(sms("2", "+447700900002"));
  await new Promise((r) => setTimeout(r, 5));
  w.receive(sms("3", "+447700900001")); // arrives while the first sender's run is going: waits for the next run
  await w.idle();
  assert.equal(most, 2, "two senders at once");
  assert.ok(together >= 1);
});

test("start-up recovery: events a dead process left half-done are handled again", async () => {
  const store = new SqliteStore(":memory:");
  store.addInbound(sms("SM9"));
  store.claimInbound("sms", "+447700900001"); // the old process claimed it, then died
  const seen: InboundEvent[] = [];
  const { w } = worker(async (_c, _s, events) => { seen.push(...events); }, { store });
  assert.equal(w.recover(), 1);
  await w.idle();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].attempts, 2, "the second attempt");
  assert.equal(store.getInbound(seen[0].id)!.status, "done");
});

test("a run that throws is retried, then marked failed with the error", async () => {
  let calls = 0;
  const { store, w } = worker(async () => { calls++; throw new Error("model API is down"); }, { maxAttempts: 3 });
  const r = w.receive(sms("SMx"));
  await assert.rejects(r.done, /model API is down/);
  await w.idle();
  assert.equal(calls, 3);
  const e = store.getInbound(r.id!)!;
  assert.equal(e.status, "failed");
  assert.match(e.error!, /down/);
});

test("a run that fails once and then works is done, with its result", async () => {
  let calls = 0;
  const { store, w } = worker(async (_c, _s, events) => { if (++calls === 1) throw new Error("blip"); return events.map(() => "replied"); });
  const r = w.receive(sms("SMy"));
  assert.equal(await r.done, "replied");
  assert.equal(store.getInbound(r.id!)!.attempts, 2);
});
