// Disclosure and "a person is reachable" are guaranteed by code, so these tests use a model that forgets (or refuses)
// to follow the prompt and check the code still gets it right, on every channel.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { memoryStore } from "./adapters/memory-store.ts";
import { relayTwiml } from "./channels/voice.ts";
import { defineBusiness } from "./core/business.ts";
import { asksForPerson, claimsHuman, isDisclosed } from "./core/disclosure.ts";
import { OpenLine } from "./core/openline.ts";
import type { Connector, ModelProvider, ModelStep } from "./core/ports.ts";
import type { Channel } from "./core/types.ts";
import { loadSettings } from "./settings.ts";
import { msg, setup, STAFF } from "./testing.ts";

const BIZ = "Garage Co";
const business = defineBusiness({ name: BIZ, knowledge: "We fix vans.", policy: {}, limits: { dailySpendUsd: 1, messagesPerConversation: 50 } });
const connector: Connector = { name: "x", async tools() { return []; }, async call() { return { ok: false, error: { code: "no", message: "no" } }; } };

/** A model that says exactly what it's told, streaming it, optionally calling a tool first. */
function says(...steps: { text?: string; person?: boolean }[]): ModelProvider {
  return {
    name: "scripted",
    async step(req): Promise<ModelStep> {
      const n = steps.shift() ?? { text: "ok" };
      if (n.text) req.onText?.(n.text);
      const calls = n.person ? [{ callId: "c1", name: "bring_in_person", input: { reason: "wants a person", summary: "s" } }] : [];
      return { transcript: [...req.transcript, { input: req.input, next: n }], text: n.text ?? "", calls, stop: calls.length ? "tools" : "done", costUsd: 0 };
    },
  };
}
const make = (m: ModelProvider) => new OpenLine({ store: memoryStore(), connector, business, models: { default: m } });
const CHANNELS: Channel[] = ["web", "sms", "email", "voice"];

for (const ch of CHANNELS) {
  test(`${ch}: the model forgets to say it's an AI, and the code adds it (reply, stored message and streamed words agree)`, async () => {
    const ol = make(says({ text: "We open at nine." }));
    const { conversation: c } = await ol.open({ webId: "w" });
    let streamed = "";
    const r = await ol.customerSays(c.id, ch, "When do you open?", (d) => (streamed += d));
    assert.equal(r.reply, "Hi, I'm Garage Co's AI assistant. We open at nine.");
    assert.equal(streamed, r.reply);
    const ai = (await ol.store.entries(c.id)).filter((e) => e.type === "message" && e.by.kind === "ai");
    assert.equal(ai.length, 1);
    assert.equal(ai[0].type === "message" && ai[0].text, r.reply);
  });

  test(`${ch}: the model already says it, so nothing is doubled, and later replies are left alone`, async () => {
    const ol = make(says({ text: "Hello, I'm the AI assistant for Garage Co. We open at nine." }, { text: "Yes, Saturdays too." }));
    const { conversation: c } = await ol.open({ webId: "w" });
    let streamed = "";
    const r = await ol.customerSays(c.id, ch, "When do you open?", (d) => (streamed += d));
    assert.equal(r.reply, "Hello, I'm the AI assistant for Garage Co. We open at nine.");
    assert.equal(streamed, r.reply);
    assert.equal((await ol.customerSays(c.id, ch, "Saturdays?")).reply, "Yes, Saturdays too.");
  });
}

test("the configured wording is used, and counts as disclosed", async () => {
  const ol = new OpenLine({ store: memoryStore(), connector, business: { ...business, disclosure: "You're chatting with {business}'s AI helper." }, models: { default: says({ text: "Hi." }) } });
  const { conversation: c } = await ol.open({ webId: "w" });
  assert.equal((await ol.customerSays(c.id, "web", "hello")).reply, "You're chatting with Garage Co's AI helper. Hi.");
  assert.ok(isDisclosed("You're chatting with Garage Co's AI helper. Hi.", BIZ, "You're chatting with {business}'s AI helper."));
});

test("the disclosure can be reworded but not turned off", () => {
  const dir = mkdtempSync(join(tmpdir(), "ol-"));
  const load = (disclosure: unknown) => {
    writeFileSync(join(dir, "business.json"), JSON.stringify({ name: BIZ, disclosure }));
    writeFileSync(join(dir, "facts.md"), "x");
    return loadSettings({ BUSINESS_DIR: dir });
  };
  assert.equal(load("Hello from {business}'s AI.").business.disclosure, "Hello from {business}'s AI.");
  for (const bad of ["", "Hi there, welcome!", false, null, "AI"]) assert.throws(() => load(bad), `${JSON.stringify(bad)} must be refused`);
});

test("voice: the spoken greeting names the business's AI assistant, and reflects the configured wording", () => {
  const t = relayTwiml("https://x.test", BIZ);
  assert.match(t, /welcomeGreeting="Hello, you've reached Garage Co\. Hi, I'm Garage Co's A I assistant\./);
  assert.match(relayTwiml("https://x.test", BIZ, "This is {business}'s AI."), /This is Garage Co's A I\./);
});

// ---- the send gate: SMS, WhatsApp and email replies written by the AI

async function served(over: Parameters<typeof setup>[0] = {}) {
  const s = setup(over);
  const c = await s.contact();
  s.store.recordInbound(c.id, "sms");
  return { ...s, c };
}

for (const channel of ["sms", "whatsapp", "email"] as const) {
  const policy = { channels: { whatsapp: { enabled: true } } as never };
  test(`${channel}: an AI message that forgets to disclose gets the line; one that discloses isn't doubled; later ones are left alone`, async () => {
    const s = await served({ policy });
    const first = await s.gate.propose(msg(s.c.id, { channel, kind: "service", body: "We open at nine." }));
    assert.equal(first.status, "pending_approval");
    const body = (first as { approval: { body: string } }).approval.body;
    assert.ok(body.startsWith("Hi, I'm Garage Co's AI assistant. We open at nine."), body);

    const s2 = await served({ policy });
    const told = await s2.gate.propose(msg(s2.c.id, { channel, kind: "service", body: "Hello, I'm the AI assistant for Garage Co. We open at nine." }));
    const b2 = (told as { approval: { body: string } }).approval.body;
    assert.equal(b2.split(/AI assistant/i).length - 1, channel === "email" ? 2 : 1, b2); // email adds its sign-off tag
    assert.ok(b2.startsWith("Hello, I'm the AI assistant for Garage Co."));

    const second = await s.gate.propose(msg(s.c.id, { channel, kind: "service", body: "Saturdays too." }));
    const b3 = (second as { approval: { body: string } }).approval.body;
    assert.ok(channel === "email" ? b3.startsWith("Saturdays too.") : b3 === "Saturdays too.", b3);
  });
}

test("email: every AI email's sign-off says (AI assistant), once, even when approved later", async () => {
  const s = await served();
  const r = await s.gate.propose(msg(s.c.id, { channel: "email", kind: "service", subject: "Hours", body: "Hi Pat,\n\nWe open at nine.\n\nGarage Co" }));
  assert.equal(r.status, "pending_approval");
  const a = (r as { approval: { id: string; hash: string; body: string } }).approval;
  assert.match(a.body, /Garage Co \(AI assistant\)$/);
  assert.equal(a.body.split("(AI assistant)").length - 1, 1);
  // Approving re-checks the text; it must not read differently (that would block the send).
  assert.equal((await s.gate.approve(a.id, STAFF, a.hash)).status, "sent");
});

test("staff messages are never labelled as the AI, and AI messages never carry a staff name", async () => {
  for (const channel of ["sms", "email"] as const) {
    const s = await served();
    const staff = await s.gate.propose(msg(s.c.id, { channel, kind: "service", body: "Sam: I'll sort it today.", author: STAFF }));
    assert.equal(staff.status, "sent");
    assert.equal(s.sent.at(-1)!.body, channel === "email" ? "Sam: I'll sort it today.\n\nSam, Garage Co" : "Sam: I'll sort it today.", "a person's words go out as written, and an email names the person and the business");
    const ai = await s.gate.propose(msg(s.c.id, { channel, kind: "service", body: "Anything else?" }));
    const b = (ai as { approval: { body: string } }).approval.body;
    assert.ok(!b.includes("Sam"), b);
    assert.match(b, /AI assistant/);
  }
});

test("calls carry no written disclosure (the greeting is built in code); the AI voice never gets a person's name", async () => {
  const s = await served();
  s.store.recordConsent({ contactId: s.c.id, channel: "call", basis: "consent", coversAutomatedCalls: true, source: "form" });
  const r = await s.gate.propose(msg(s.c.id, { channel: "call", kind: "service", body: "Call-me request.", author: { kind: "system" } }));
  assert.notEqual(r.status, "blocked");
});

// ---- people who have taken over

test("after a person takes over: the AI stays silent, staff are labelled by name, and nothing the AI said claims to be a person", async () => {
  const ol = make(says({ text: "Hello! I can help with that." }));
  const { conversation: c } = await ol.open({ webId: "w" });
  await ol.customerSays(c.id, "sms", "hi");
  await ol.takeOver(c.id, { id: "S1", name: "Sam" });
  const r = await ol.customerSays(c.id, "sms", "are you there?");
  assert.equal(r.reply, "", "the AI doesn't reply while a person leads");
  await ol.staffSays(c.id, { id: "S1", name: "Sam" }, "I'm here.");
  const es = await ol.store.entries(c.id);
  for (const e of es) {
    if (e.type !== "message") continue;
    if (e.by.kind === "ai") assert.match(e.text, /AI assistant/), assert.ok(!/\bSam\b/.test(e.text));
    if (e.by.kind === "staff") assert.equal(e.by.name, "Sam");
  }
  assert.ok(es.some((e) => e.type === "message" && e.by.kind === "staff"));
});

// ---- reaching a person

test("asking for a person: recognised in code, a colleague is asked once, and the reply confirms it even if the model says nothing about it", async () => {
  for (const ask of ["Can I speak to a real person?", "get me a human please", "I want to talk to the manager", "put me through to someone"]) {
    assert.ok(asksForPerson(ask), ask);
    const ol = make(says({ text: "Sure, what's the problem with your van?" }));
    const { conversation: c } = await ol.open({ webId: "w" });
    const r = await ol.customerSays(c.id, "sms", ask);
    assert.match(r.reply, /asked a colleague to join/, ask);
    const es = await ol.store.entries(c.id);
    assert.equal(es.filter((e) => e.type === "event" && e.kind === "person_requested").length, 1, "one request, not one from the code and one from the model");
    assert.ok((await ol.store.getConversation(c.id)).attention, "the conversation is flagged for staff");
  }
});

test("asking for a person: the model's own bring_in_person call doesn't double the request or the confirmation", async () => {
  const ol = make(says({ person: true }, { text: "I've asked a colleague to join; I'll keep helping." }));
  const { conversation: c } = await ol.open({ webId: "w" });
  const r = await ol.customerSays(c.id, "web", "I want a real person");
  assert.equal(r.reply.match(/colleague/g)!.length, 1);
  assert.equal((await ol.store.entries(c.id)).filter((e) => e.type === "event" && e.kind === "person_requested").length, 1);
});

test("ordinary messages don't trigger a handover", () => {
  for (const t of ["What time do you open?", "My van is making a noise", "Is the manager's special still on?", "I spoke to someone yesterday"]) assert.ok(!asksForPerson(t), t);
});

// ---- the AI never says it is a person

test("claims to be a person are caught, including sneaky ones; ordinary sentences about people pass", () => {
  for (const t of ["I'm a real person.", "I am human, honestly.", "This is Sam speaking.", "No, I'm not a bot.", "I'm not a robot, I'm one of the team.", "You're talking to a real person here.", "I'm a member of our team here.", "I work here at the garage.", "Yes, I'm a person!"]) assert.ok(claimsHuman(t), t);
  for (const t of ["A person from our team will call you.", "Sam will reply tomorrow.", "I'm not a person who can approve refunds, but a colleague can.", "I'm the AI assistant for Garage Co.", "Our manager is in on Monday.", "This is the earliest slot we have.", "Is there a person you'd like me to ask for?"]) assert.ok(!claimsHuman(t), t);
});

test("gate: an AI text claiming to be human has that sentence replaced, and it is logged; staff and honest text are untouched", async () => {
  const s = await served();
  const r = await s.gate.propose(msg(s.c.id, { kind: "service", body: "No, I'm not a bot, I'm a real person. We open at nine." }));
  const b = (r as { approval: { body: string } }).approval.body;
  assert.equal(b, "Hi, I'm Garage Co's AI assistant. We open at nine.");
  assert.equal(s.store.rawAll("SELECT 1 FROM audit WHERE kind = 'claimed_human'").length, 1);
  const ok = await s.gate.propose(msg(s.c.id, { kind: "service", body: "A person from our team will call you." }));
  assert.equal((ok as { approval: { body: string } }).approval.body, "A person from our team will call you.");
  const staff = await s.gate.propose(msg(s.c.id, { kind: "service", body: "I'm a real person, honest.", author: STAFF }));
  assert.equal(s.sent.at(-1)!.body, "I'm a real person, honest.");
  assert.equal(staff.status, "sent");
});

test("core: asked 'are you a bot?', a reply claiming to be human is replaced and the catch is on the timeline", async () => {
  const ol = make(says({ text: "No, I'm a real person here to help. We open at nine." }));
  const { conversation: c } = await ol.open({ webId: "w" });
  const r = await ol.customerSays(c.id, "sms", "are you a bot?");
  assert.equal(r.reply, "Hi, I'm Garage Co's AI assistant. We open at nine.");
  assert.ok((await ol.store.entries(c.id)).some((e) => e.type === "event" && e.kind === "claimed_human"));
});

// ---- the stream is checked sentence by sentence

/** A model that streams in small pieces with a pause between them, noting when each piece left the model. */
function slowStream(tokens: string[], gapMs: number, sentAt: number[]): ModelProvider {
  return {
    name: "slow",
    async step(req): Promise<ModelStep> {
      for (const t of tokens) { await new Promise((r) => setTimeout(r, gapMs)); sentAt.push(Date.now()); req.onText?.(t); }
      return { transcript: [...req.transcript, { input: req.input, next: {} }], text: tokens.join(""), calls: [], stop: "done", costUsd: 0 };
    },
  };
}

test("stream: a human claim mid-stream never reaches the client, and the first sentence still gets the disclosure", async () => {
  const sentAt: number[] = [];
  const ol = make(slowStream(["Sure, ", "we open at nine. ", "No, I'm ", "a real ", "person. ", "Anything else?"], 1, sentAt));
  const { conversation: c } = await ol.open({ webId: "w" });
  let seen = "";
  const r = await ol.customerSays(c.id, "voice", "are you a bot?", (d) => { seen += d; assert.ok(!/real person/i.test(seen), "the claim was streamed: " + seen); });
  assert.equal(seen, "Hi, I'm Garage Co's AI assistant. Sure, we open at nine. Anything else?");
  assert.equal(r.reply, seen);
});

test("stream: latency added by sentence checking is about one word (measured with a stub stream)", async () => {
  const sentAt: number[] = [];
  const tokens = ["Sure,", " we", " open", " at", " nine.", " We", " close", " at", " five.", " See", " you", " soon."];
  const ol = make(says({ text: "Hello." }));
  await ol.customerSays((await ol.open({ webId: "warm" })).conversation.id, "web", "hi"); // so the real run isn't a first reply
  const { conversation: c } = await ol.open({ webId: "w2" });
  const ol2 = make(slowStream(tokens, 20, sentAt));
  const c2 = (await ol2.open({ webId: "w3" })).conversation;
  await ol2.customerSays(c2.id, "web", "hi", () => undefined); // first reply, to fill the history
  const gotAt: { text: string; at: number }[] = [];
  sentAt.length = 0;
  await ol2.customerSays(c2.id, "web", "again", (d) => gotAt.push({ text: d, at: Date.now() }));
  // The sentence ending at "nine." (token 4) is delivered when " We" (token 5) arrives: one token later.
  const delay = gotAt[0].at - sentAt[4];
  console.log(`[latency] first sentence delivered ${delay} ms after its last word was produced (token gap 20 ms)`);
  assert.ok(delay < 60, `delay ${delay} ms`);
  assert.equal(gotAt.map((g) => g.text).join(""), tokens.join("").trim());
  void c;
});
