// Property-style tests: many random situations, one rule. Whatever the proposer says and whatever the state, nothing
// reaches a transport unless an independent oracle (written here from the rules, not copied from gate.ts) agrees it
// was lawful and approved at the moment it was sent. fast-check isn't a dependency, so the generator is hand-written
// with a seeded random source: a failure prints its seed and can be replayed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteStore } from "../adapters/sqlite-store.ts";
import { addressFor, defaultPolicy, normalisePhone, SendGate, type Author, type MessageKind, type SendChannel, type TpsResult } from "./gate.ts";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHANNELS: SendChannel[] = ["email", "sms", "call", "whatsapp"];
const OPT_OUT: Record<string, string> = { sms: "Reply STOP to opt out.", email: "To stop hearing from us, reply STOP.", whatsapp: "Reply STOP to opt out." };

test("property: no transport call happens unless the oracle says it was lawful and approved", async () => {
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
    const chance = (p: number) => r() < p;

    let now = Date.parse("2026-11-26T10:00:00Z");
    const store = new SqliteStore(":memory:", () => new Date(now));
    const policy = defaultPolicy({
      sender: { name: chance(0.9) ? "Garage Co" : "", address: "1 High Street" },
      channels: { email: { enabled: chance(0.8) }, sms: { enabled: chance(0.8) }, call: { enabled: chance(0.8) }, whatsapp: { enabled: chance(0.5) } },
      approval: { reply: pick(["required", "off"] as const), outreach: pick(["required", "off"] as const), call: pick(["required", "off"] as const) },
      caps: { perContactPerDay: 1 + Math.floor(r() * 3), servicePerContactPerDay: 1 + Math.floor(r() * 3), perChannelPerDay: 5, perBusinessPerDay: 8, spendPerDayGbp: 0.5 },
      autoAppendOptOut: chance(0.7),
    });
    let paused = chance(0.1);
    const tpsAnswer: TpsResult = pick(["registered", "clear", "unknown"]);

    // Everything the transport is asked to do is judged against the state at that exact moment.
    const violations: string[] = [];
    let calls = 0;
    const transports = Object.fromEntries(CHANNELS.map((ch) => [ch, async (m: { to: string; body: string }) => {
      calls++;
      const approval = store.listApprovals({ limit: 1000 }).find((a) => a.channel === ch && a.address === m.to && a.body === m.body && a.status === "sending");
      if (!approval) { violations.push("sent without an approval row in 'sending'"); return { ok: true as const }; }
      const c = store.contact(approval.contactId)!;
      const addrs = [c.phone && normalisePhone(c.phone), c.email && c.email.toLowerCase()].filter(Boolean) as string[];
      if (paused) violations.push("sent while paused");
      if (!policy.channels[ch].enabled) violations.push("sent on a switched-off channel");
      if (store.isSuppressed(addrs, ch)) violations.push("sent to an opted-out contact");
      if (m.to !== addressFor(c, ch)) violations.push("sent to an address that isn't the contact's");
      const inbound = store.lastInboundAt(c.id);
      const service = inbound !== null && now - Date.parse(inbound) <= policy.serviceWindowDays * 86_400_000;
      const cls = ch === "call" ? "call" : service ? "reply" : "outreach";
      if (approval.kind === "service" && !service) violations.push("treated as service without a recent inbound");
      if (!service) {
        if (OPT_OUT[ch] && !m.body.toLowerCase().includes(OPT_OUT[ch].toLowerCase())) violations.push("marketing without opt-out line");
        if (!policy.sender.name) violations.push("marketing without sender");
        const cs = store.consents(c.id).filter((k) => !k.revokedAt && (k.channel === ch || k.channel === "all"));
        const company = c.recipientType === "company";
        if (ch === "call") {
          if (!cs.some((k) => k.basis === "consent" && k.coversAutomatedCalls)) violations.push("automated marketing call without consent");
        } else if (company ? cs.length === 0 : !cs.some((k) => k.basis === "consent" || ((k.basis === "soft_opt_in" || k.basis === "existing_customer") && (ch === "email" || ch === "sms")))) {
          violations.push("marketing without consent/basis");
        }
      }
      // Approval: unless a person wrote it, or the business turned it off for this class, a person must have decided.
      const personWrote = approval.author.kind === "staff";
      const humanDecided = approval.decidedBy?.startsWith("staff:") === true;
      if (!personWrote && policy.approval[cls] === "required" && !humanDecided) violations.push("sent without human approval");
      if (humanDecided && approval.hash.length !== 64) violations.push("approval has no payload hash");
      return { ok: true as const };
    }]));

    const gate = new SendGate({ store, policy, transports, tps: async () => tpsAnswer, clock: () => new Date(now), paused: () => paused });
    const human = { kind: "staff", id: "staff:sam", name: "Sam" } as const;

    // A few contacts of random shape, with random consent and history.
    const contacts = [];
    for (let i = 0; i < 3; i++) {
      const c = await store.createCustomer({ phone: `+4477009000${i}${i}`, email: `p${i}@example.test`, recipientType: pick(["company", "individual", "unknown", undefined]) });
      contacts.push(c);
      if (chance(0.5)) store.recordConsent({ contactId: c.id, channel: pick<SendChannel | "all">(["all", ...CHANNELS]), basis: pick(["consent", "soft_opt_in", "legitimate_interests", "existing_customer"] as const), coversAutomatedCalls: chance(0.4), source: "test" });
      if (chance(0.5)) store.recordInbound(c.id, "sms");
      if (chance(0.15)) gate.optOut({ contactId: c.id, reason: "STOP", source: "sms" });
    }

    const authors: Author[] = [{ kind: "ai" }, { kind: "mcp" }, { kind: "system" }, human];
    const steps = 4 + Math.floor(r() * 6);
    for (let s = 0; s < steps; s++) {
      const c = pick(contacts);
      const p = await gate.propose({
        channel: pick(CHANNELS), contactId: c.id, kind: pick<MessageKind>(["service", "marketing"]), body: pick(["Hello there", "x".repeat(50), "Reply STOP to opt out. Hi", " "]),
        author: pick(authors), automated: pick([true, undefined]), queueOnly: chance(0.2),
      });
      if (p.status === "pending_approval") {
        const roll = r();
        if (roll < 0.15) store.rawRun("UPDATE approvals SET body = 'tampered' WHERE id = ?", p.approval.id); // tampering
        if (chance(0.2)) gate.optOut({ contactId: p.approval.contactId, reason: "STOP", source: "sms" }); // opt-out mid-way
        if (chance(0.1)) paused = true;
        try {
          if (roll < 0.5) await gate.approve(p.approval.id, human, chance(0.15) ? "bad" : p.approval.hash);
          else if (roll < 0.7) gate.reject(p.approval.id, human, "not right");
        } catch { /* refusals are the point */ }
        paused = chance(0.1) ? paused : false;
      }
      now += chance(0.2) ? 86_400_000 * 3 : 60_000;
    }

    assert.deepEqual(violations, [], `seed ${seed}: ${violations.join("; ")}`);
    // Every send has exactly one release row, and every release row follows the gate's own audit trail.
    const releases = store.auditLog({ limit: 10_000 }).filter((e) => e.kind === "release").length;
    assert.equal(releases, calls + store.auditLog({ limit: 10_000 }).filter((e) => e.kind === "no_transport").length, `seed ${seed}: sends and release rows differ`);
    assert.equal(store.verifyAudit(), null, `seed ${seed}: audit chain broken`);
  }
});

test("property: a hand-built gate has no way to reach its transports except through propose and approve", () => {
  const store = new SqliteStore(":memory:");
  const gate = new SendGate({ store, policy: defaultPolicy(), transports: { sms: async () => ({ ok: true }) } });
  const reachable = new Set<string>();
  for (let o: object | null = gate; o; o = Object.getPrototypeOf(o)) for (const k of Reflect.ownKeys(o)) reachable.add(String(k));
  // Private (#) fields don't appear as properties at all. Nothing named like a transport or sender is public.
  assert.deepEqual([...reachable].filter((k) => /transport|deliver|sender/i.test(k)), []);
  assert.deepEqual(Object.keys(gate), [], "no enumerable state on the instance");
});
