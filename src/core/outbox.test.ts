// The outbox (the approvals table): a send that hangs or a process that stops mid-send never leaves a message stuck in
// "sending", and nothing is ever sent twice. See the top of gate.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteStore } from "../adapters/sqlite-store.ts";
import { defaultPolicy, payloadHash, SendGate, UNCERTAIN_SEND, type Transport } from "./gate.ts";
import { msg, STAFF } from "../testing.ts";

const STAFF_PHONE = "+447700900999";

function outbox(o: { transport?: Transport; sendTimeoutMs?: number } = {}) {
  let t = Date.parse("2026-11-26T10:00:00Z");
  const clock = () => new Date(t);
  const store = new SqliteStore(":memory:", clock);
  const sent: { to: string; body: string }[] = [];
  const sms: Transport = o.transport ?? (async (m) => (sent.push(m), { ok: true, id: "SM1" }));
  // The staff notice goes through the same sms transport, so count customer sends separately.
  const gate = new SendGate({ store, policy: defaultPolicy({ sender: { name: "Garage Co" } }), transports: { sms }, clock, staffNumbers: [STAFF_PHONE], sendTimeoutMs: o.sendTimeoutMs });
  return { store, gate, sent, advanceMs: (ms: number) => { t += ms; } };
}

/** A row exactly as a process leaves it when it dies after calling the transport. */
function leftSending(store: SqliteStore, contactId: string) {
  const body = "Your car is ready.";
  return store.createApproval({
    status: "sending", channel: "sms", contactId, address: "+447700900001", body, hash: payloadHash({ channel: "sms", address: "+447700900001", body }),
    kind: "service", actionClass: "reply", author: { kind: "ai" }, decidedBy: "policy:approval-off:reply",
  });
}

test("a row a crashed process left in 'sending' becomes failed and uncertain, staff are told, and it is not re-sent", async () => {
  const o = outbox();
  const c = await o.store.createCustomer({ phone: "+447700900001", recipientType: "individual" });
  const a = leftSending(o.store, c.id);
  o.advanceMs(5 * 60_000);
  const stuck = await o.gate.recoverStuckSends();
  assert.deepEqual(stuck.map((x) => x.id), [a.id]);
  const after = o.store.getApproval(a.id)!;
  assert.equal(after.status, "failed");
  assert.deepEqual(after.result, { error: UNCERTAIN_SEND, uncertain: true });
  assert.ok(!o.sent.some((m) => m.to === "+447700900001"), "never re-sent to the customer");
  assert.ok(o.sent.some((m) => m.to === STAFF_PHONE && /may not have arrived/.test(m.body)), "a person is told");
  assert.ok(o.store.auditLog({ limit: 50 }).some((e) => e.kind === "failed" && e.approvalId === a.id && (e.data as { uncertain?: boolean }).uncertain));
  assert.deepEqual(await o.gate.recoverStuckSends(), [], "a second sweep finds nothing");
});

test("a send still in flight in another process (a fresh 'sending' row) is left alone", async () => {
  const o = outbox();
  const c = await o.store.createCustomer({ phone: "+447700900001", recipientType: "individual" });
  const a = leftSending(o.store, c.id);
  o.advanceMs(30_000);
  assert.deepEqual(await o.gate.recoverStuckSends(), []);
  assert.equal(o.store.getApproval(a.id)!.status, "sending");
});

test("a transport that hangs: the send is failed and uncertain after the timeout, and a late answer records the truth", async () => {
  let finish!: (r: { ok: true; id: string }) => void;
  const o = outbox({ transport: () => new Promise((r) => { finish = r; }), sendTimeoutMs: 20 });
  const c = await o.store.createCustomer({ phone: "+447700900001", recipientType: "individual" });
  // A person's own message sends without approval; they never wrote to us, so it is marketing and needs consent.
  o.store.recordConsent({ contactId: c.id, channel: "sms", basis: "consent", source: "form, 3 Nov" });
  const out = await o.gate.propose({ ...msg(c.id), author: STAFF });
  assert.equal(out.status, "failed");
  const id = out.status === "failed" ? out.approval.id : "";
  assert.equal(o.store.getApproval(id)!.status, "failed");
  assert.equal((o.store.getApproval(id)!.result as { uncertain?: boolean }).uncertain, true);
  finish({ ok: true, id: "SM-late" });
  await new Promise((res) => setTimeout(res, 5));
  assert.equal(o.store.getApproval(id)!.status, "sent", "the provider's late yes replaces 'uncertain'");
  assert.equal((o.store.getApproval(id)!.result as { providerId?: string }).providerId, "SM-late");
});

test("a finished send can't be overwritten, and the same dedupe key never sends twice", async () => {
  const o = outbox();
  const c = await o.store.createCustomer({ phone: "+447700900001", recipientType: "individual" });
  o.store.recordInbound(c.id, "sms");
  const req = { ...msg(c.id), kind: "service" as const, author: STAFF, dedupeKey: "reply:sms:1" };
  const [a, b] = await Promise.all([o.gate.propose(req), o.gate.propose(req)]);
  assert.deepEqual([a.status, b.status].sort(), ["duplicate", "sent"]);
  assert.equal(o.sent.length, 1);
  const id = a.status === "sent" ? a.approval.id : b.status === "sent" ? b.approval.id : "";
  o.store.finishApproval(id, "failed", { error: "late nonsense" });
  assert.equal(o.store.getApproval(id)!.status, "sent", "only sending (or uncertain) rows can be finished");
});
