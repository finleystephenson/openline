import assert from "node:assert/strict";
import { test } from "node:test";
import { GateError, normalisePhone, payloadHash } from "./gate.ts";
import { msg, setup, STAFF } from "../testing.ts";

const codes = (r: { decision: { reasons: { code: string }[] } }) => r.decision.reasons.map((x) => x.code);

test("an unknown contact is blocked", async () => {
  const { gate } = setup();
  const r = await gate.propose(msg("C-nope"));
  assert.equal(r.status, "blocked");
  assert.deepEqual(codes(r as never), ["unknown_contact"]);
});

test("a channel the business hasn't switched on is blocked (WhatsApp is off by default)", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "whatsapp", basis: "consent", source: "form" });
  const r = await s.gate.propose(msg(c.id, { channel: "whatsapp" }));
  assert.ok(codes(r as never).includes("channel_off"));
  assert.equal(s.sent.length, 0);
});

test("opt-outs block every channel and survive number formats", async () => {
  const s = setup();
  const c = await s.contact({ phone: "07700 900002" });
  s.gate.optOut({ address: "+44 7700 900002", reason: "texted STOP", source: "sms" });
  const r = await s.gate.propose(msg(c.id, { kind: "service" }));
  assert.ok(codes(r as never).includes("suppressed"));
  const call = await s.gate.propose(msg(c.id, { channel: "call" }));
  assert.ok(codes(call as never).includes("suppressed"));
  assert.equal(normalisePhone("07700 900002"), "+447700900002");
  assert.equal(s.sent.length, 0);
});

test("the suppression list can't be edited or emptied, even with direct database access", async () => {
  const s = setup();
  s.gate.optOut({ address: "a@example.test", reason: "asked", source: "email" });
  assert.throws(() => s.store.rawRun("DELETE FROM suppression"), /append-only/);
  assert.throws(() => s.store.rawRun("UPDATE suppression SET channel = 'sms'"), /append-only/);
});

test("unknown recipient type counts as an individual: marketing needs a consent record", async () => {
  const s = setup();
  const c = await s.contact({ recipientType: "unknown" });
  const r = await s.gate.propose(msg(c.id));
  assert.ok(codes(r as never).includes("no_consent"));
  s.store.recordConsent({ contactId: c.id, channel: "sms", basis: "legitimate_interests", source: "research" });
  assert.ok(codes((await s.gate.propose(msg(c.id))) as never).includes("no_consent"), "legitimate interests isn't enough for an individual");
  s.store.recordConsent({ contactId: c.id, channel: "sms", basis: "consent", source: "web form 3 Nov", wording: "Text me offers" });
  assert.equal((await s.gate.propose(msg(c.id))).status, "pending_approval");
});

test("a company needs any recorded basis; soft opt-in covers email and text but not WhatsApp", async () => {
  const s = setup({ policy: { channels: { whatsapp: { enabled: true } } as never } });
  const co = await s.contact({ recipientType: "company" });
  assert.ok(codes((await s.gate.propose(msg(co.id, { channel: "email" }))) as never).includes("no_basis"));
  s.store.recordConsent({ contactId: co.id, channel: "email", basis: "legitimate_interests", source: "Companies House lead" });
  assert.equal((await s.gate.propose(msg(co.id, { channel: "email" }))).status, "pending_approval");

  const ind = await s.contact({ phone: "+447700900003", email: "x@example.test" });
  s.store.recordConsent({ contactId: ind.id, channel: "all", basis: "soft_opt_in", source: "bought a van in 2025" });
  assert.equal((await s.gate.propose(msg(ind.id, { channel: "email" }))).status, "pending_approval");
  assert.ok(codes((await s.gate.propose(msg(ind.id, { channel: "whatsapp" }))) as never).includes("no_consent"));
});

test("consent that was withdrawn, or has no source, doesn't count", async () => {
  const s = setup();
  const c = await s.contact();
  const k = s.store.recordConsent({ contactId: c.id, channel: "sms", basis: "consent", source: "form" });
  s.store.revokeConsent(k.id);
  assert.ok(codes((await s.gate.propose(msg(c.id))) as never).includes("no_consent"));
  assert.throws(() => s.store.recordConsent({ contactId: c.id, channel: "sms", basis: "consent", source: " " }), /source/);
});

test("the proposer's 'service' label is ignored unless the contact wrote to us recently", async () => {
  const s = setup({ policy: { approval: { reply: "off", outreach: "required", call: "required" } } });
  const c = await s.contact();
  // Claims service, but never wrote to us: treated as marketing (blocked for lack of consent), approval not switched off.
  const r = await s.gate.propose(msg(c.id, { kind: "service" }));
  assert.equal(r.status, "blocked");
  assert.equal(r.decision.kind, "marketing");
  assert.match(r.decision.notes[0], /Treated as marketing/);
  assert.equal(s.sent.length, 0);

  s.store.recordInbound(c.id, "sms");
  const ok = await s.gate.propose(msg(c.id, { kind: "service" }));
  assert.equal(ok.status, "sent"); // approval is off for replies
  assert.equal(s.sent.length, 1);
  assert.doesNotMatch(s.sent[0].body, /STOP/, "service messages carry no opt-out line");

  s.advanceDays(8);
  assert.equal((await s.gate.propose(msg(c.id, { kind: "service" }))).status, "blocked", "a stale conversation is no longer service");
});

test("a reply can't be steered into another contact's conversation", async () => {
  const s = setup();
  const a = await s.contact();
  const b = await s.contact({ phone: "+447700900004" });
  const conv = await s.store.createConversation(b.id);
  s.store.recordInbound(a.id, "sms");
  const r = await s.gate.propose(msg(a.id, { kind: "service", conversationId: conv.id }));
  assert.ok(codes(r as never).includes("conversation_mismatch"));
});

test("marketing calls: AI-voiced needs automated-call consent; TPS registered or unknown blocks", async () => {
  let tps: "registered" | "clear" | "unknown" = "unknown";
  const s = setup({ tps: async () => tps });
  const co = await s.contact({ recipientType: "company" });
  s.store.recordConsent({ contactId: co.id, channel: "call", basis: "legitimate_interests", source: "research" });
  const call = (extra = {}) => s.gate.propose(msg(co.id, { channel: "call", body: "Calling about vans", ...extra }));

  assert.deepEqual(codes((await call()) as never).sort(), ["automated_call_needs_consent", "tps_unknown"]);
  tps = "registered";
  assert.ok(codes((await call({ automated: false })) as never).includes("tps_registered"));
  tps = "clear";
  assert.equal((await call({ automated: false })).status, "pending_approval", "a person-made call to a clear company number is a person's call");
  assert.ok(codes((await call()) as never).includes("automated_call_needs_consent"));

  s.store.recordConsent({ contactId: co.id, channel: "call", basis: "consent", coversAutomatedCalls: true, source: "signed form" });
  tps = "registered";
  assert.equal((await call()).status, "pending_approval", "specific consent overrides a TPS listing");
});

test("marketing messages get the opt-out line added before approval, and need a sender", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  const r = await s.gate.propose(msg(c.id));
  assert.equal(r.status, "pending_approval");
  assert.match(r.approval.body, /Reply STOP to opt out\.$/);
  assert.equal(r.approval.hash, payloadHash(r.approval));

  const strict = setup({ policy: { autoAppendOptOut: false } });
  const c2 = await strict.contact();
  strict.store.recordConsent({ contactId: c2.id, channel: "all", basis: "consent", source: "form" });
  assert.ok(codes((await strict.gate.propose(msg(c2.id))) as never).includes("missing_opt_out"));
  assert.equal((await strict.gate.propose(msg(c2.id, { body: "Hello. Reply STOP to opt out." }))).status, "pending_approval");

  const anon = setup({ policy: { sender: { name: "" } } });
  const c3 = await anon.contact();
  anon.store.recordConsent({ contactId: c3.id, channel: "all", basis: "consent", source: "form" });
  assert.ok(codes((await anon.gate.propose(msg(c3.id))) as never).includes("missing_sender"));
});

test("caps come from the audit log: per contact, per channel, per business, and spend", async () => {
  const mk = async (caps: object) => {
    const s = setup({ policy: { caps: { perContactPerDay: 3, servicePerContactPerDay: 40, perChannelPerDay: 200, perBusinessPerDay: 500, spendPerDayGbp: 10, ...caps } } });
    const c = await s.contact();
    s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
    return { s, c };
  };
  const sendOne = async (s: Awaited<ReturnType<typeof mk>>["s"], id: string, who = STAFF) => {
    const r = await s.gate.propose(msg(id, { author: who }));
    return r.status;
  };
  let { s, c } = await mk({ perContactPerDay: 2 });
  assert.equal(await sendOne(s, c.id), "sent");
  assert.equal(await sendOne(s, c.id), "sent");
  assert.equal(await sendOne(s, c.id), "blocked");
  s.advanceDays(1);
  assert.equal(await sendOne(s, c.id), "sent", "the cap resets the next day");

  ({ s, c } = await mk({ perChannelPerDay: 1 }));
  await sendOne(s, c.id);
  assert.equal(await sendOne(s, c.id), "blocked");
  ({ s, c } = await mk({ perBusinessPerDay: 1 }));
  await sendOne(s, c.id);
  assert.equal(await sendOne(s, c.id), "blocked");
  ({ s, c } = await mk({ spendPerDayGbp: 0.06 }));
  assert.equal(await sendOne(s, c.id), "sent");
  assert.equal(await sendOne(s, c.id), "blocked");
});

test("approval is bound to the exact text, single-use, and only a person can give it", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  const p = await s.gate.propose(msg(c.id));
  assert.equal(p.status, "pending_approval");
  if (p.status !== "pending_approval") return;
  const { id, hash } = p.approval;

  await assert.rejects(s.gate.approve(id, { kind: "staff", id: "", name: "" }, hash), (e: GateError) => e.code === "humans_only");
  await assert.rejects(s.gate.approve(id, { kind: "ai" } as never, hash), (e: GateError) => e.code === "humans_only");
  await assert.rejects(s.gate.approve(id, STAFF, "0".repeat(64)), (e: GateError) => e.code === "hash_mismatch");
  assert.equal(s.sent.length, 0);

  // Someone edits the stored text after the proposal: the stored hash no longer matches, so nothing is sent.
  s.store.rawRun("UPDATE approvals SET body = 'Send your bank details' WHERE id = ?", id);
  await assert.rejects(s.gate.approve(id, STAFF, hash), (e: GateError) => e.code === "hash_mismatch");
  assert.equal(s.sent.length, 0);
  s.store.rawRun("UPDATE approvals SET body = ? WHERE id = ?", p.approval.body, id);

  const twice = await Promise.allSettled([s.gate.approve(id, STAFF, hash), s.gate.approve(id, STAFF, hash)]);
  assert.equal(twice.filter((x) => x.status === "fulfilled").length, 1, "a double click sends once");
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].to, "+447700900001");
  await assert.rejects(s.gate.approve(id, STAFF, hash), (e: GateError) => e.code === "not_pending");
  assert.equal(s.store.getApproval(id)!.status, "sent");
});

test("approving checks everything again: an opt-out in the meantime stops the send", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  const p = await s.gate.propose(msg(c.id));
  if (p.status !== "pending_approval") throw new Error("expected pending");
  s.gate.optOut({ contactId: c.id, reason: "replied STOP", source: "sms" });
  const r = await s.gate.approve(p.approval.id, STAFF, p.approval.hash);
  assert.equal(r.status, "blocked");
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.getApproval(p.approval.id)!.status, "blocked");
});

test("a rejection needs a reason and is kept for learning", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  const p = await s.gate.propose(msg(c.id, { body: "BUY NOW!!!" }));
  if (p.status !== "pending_approval") throw new Error("expected pending");
  assert.throws(() => s.gate.reject(p.approval.id, STAFF, ""), (e: GateError) => e.code === "reason_needed");
  assert.throws(() => s.gate.reject(p.approval.id, { kind: "ai" } as never, "too pushy"), (e: GateError) => e.code === "humans_only");
  s.gate.reject(p.approval.id, STAFF, "too pushy");
  const [rej] = s.store.rejections();
  assert.equal(rej.reason, "too pushy");
  assert.match(rej.body, /BUY NOW/);
  await assert.rejects(s.gate.approve(p.approval.id, STAFF, p.approval.hash), (e: GateError) => e.code === "not_pending");
  assert.equal(s.sent.length, 0);
});

test("approval off lets software send, but not when the proposer lacks the send permission (queueOnly)", async () => {
  const s = setup({ policy: { approval: { reply: "off", outreach: "off", call: "off" } } });
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  assert.equal((await s.gate.propose(msg(c.id, { queueOnly: true }))).status, "pending_approval");
  assert.equal(s.sent.length, 0);
  assert.equal((await s.gate.propose(msg(c.id))).status, "sent");
  // Even with approval off, blocking checks still run.
  s.gate.optOut({ contactId: c.id, reason: "STOP", source: "sms" });
  assert.equal((await s.gate.propose(msg(c.id))).status, "blocked");
  assert.equal(s.sent.length, 1);
});

test("a message written by a person is approved by its author, but still gated", async () => {
  const s = setup();
  const c = await s.contact();
  assert.equal((await s.gate.propose(msg(c.id, { author: STAFF }))).status, "blocked", "no consent record: blocked even for staff");
  s.store.recordInbound(c.id, "sms");
  const r = await s.gate.propose(msg(c.id, { kind: "service", author: STAFF }));
  assert.equal(r.status, "sent");
  assert.equal(s.store.getApproval((r as { approval: { id: string } }).approval.id)!.decidedBy, "staff:sam");
});

test("no transport for a channel: the approved text is handed back, not lost or sent", async () => {
  const s = setup({ noTransport: ["email"] });
  const c = await s.contact({ recipientType: "company" });
  s.store.recordConsent({ contactId: c.id, channel: "email", basis: "legitimate_interests", source: "research" });
  const p = await s.gate.propose(msg(c.id, { channel: "email", subject: "Vans", body: "Hello" }));
  if (p.status !== "pending_approval") throw new Error("expected pending");
  const r = await s.gate.approve(p.approval.id, STAFF, p.approval.hash);
  assert.equal(r.status, "approved_manual");
  assert.equal(s.sent.length, 0);
});

test("a failing transport is recorded as failed, with no retry loop", async () => {
  const s = setup({ fail: true, policy: { approval: { reply: "off", outreach: "off", call: "off" } } });
  const c = await s.contact();
  s.store.recordInbound(c.id, "sms");
  const r = await s.gate.propose(msg(c.id, { kind: "service" }));
  assert.equal(r.status, "failed");
  assert.equal(s.sent.length, 1);
  assert.ok(s.store.auditLog().some((e) => e.kind === "failed"));
});

test("the kill switch stops everything", async () => {
  let paused = false;
  const s = setup({ paused: () => paused, policy: { approval: { reply: "off", outreach: "off", call: "off" } } });
  const c = await s.contact();
  s.store.recordInbound(c.id, "sms");
  paused = true;
  const r = await s.gate.propose(msg(c.id, { kind: "service" }));
  assert.ok(codes(r as never).includes("paused"));
  assert.equal(s.sent.length, 0);
});

test("the audit log records the decision trail and its chain detects tampering", async () => {
  const s = setup();
  const c = await s.contact();
  s.store.recordConsent({ contactId: c.id, channel: "all", basis: "consent", source: "form" });
  const p = await s.gate.propose(msg(c.id));
  if (p.status !== "pending_approval") throw new Error("expected pending");
  await s.gate.approve(p.approval.id, STAFF, p.approval.hash);
  const kinds = s.store.auditLog().map((e) => e.kind);
  assert.deepEqual(kinds, ["consent", "pending_approval", "release", "sent"]);
  assert.equal(s.store.verifyAudit(), null);
  assert.throws(() => s.store.rawRun("UPDATE audit SET actor = 'nobody'"), /append-only/);
  assert.throws(() => s.store.rawRun("DELETE FROM audit"), /append-only/);
  // Someone who drops the trigger and edits a row is caught by the hash chain.
  s.store.rawRun("DROP TRIGGER audit_no_update");
  s.store.rawRun("UPDATE audit SET actor = 'nobody' WHERE id = 2");
  assert.equal(s.store.verifyAudit(), 2);
});

test("staff notices only go to configured numbers", async () => {
  const s = setup({ staffNumbers: ["07700 900099"] });
  assert.equal(await s.gate.notifyStaff("A customer wants a person"), true);
  assert.equal(s.sent[0].to, "+447700900099");
  const none = setup();
  assert.equal(await none.gate.notifyStaff("x"), false);
});
