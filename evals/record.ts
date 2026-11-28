// Records real OpenLine conversations for the project page: real model, real Overthought engine, nothing written by
// hand except what the customer says, what the (clearly simulated) colleagues do, and the business events that start
// a conversation. Usage: node --env-file=.env evals/record.ts [scenario...]   Output: evals/recordings/<scenario>.json

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { anthropic } from "../src/adapters/anthropic.ts";
import { memoryStore } from "../src/adapters/memory-store.ts";
import { OpenLine, type Staff } from "../src/core/openline.ts";
import type { Channel, Entry } from "../src/core/types.ts";
import { overthoughtBusiness } from "../examples/overthought/business.ts";
import { loadOverthought, overthoughtConnector } from "../examples/overthought/connector.ts";

// Overthought & Co.'s own support team, standing in for real colleagues. Always marked as simulated.
const HUDSON: Staff = { id: "S-06", name: "Mrs Hudson", simulated: true };
const WELLER: Staff = { id: "S-07", name: "Sam Weller", simulated: true };

type Step =
  | { say: string } // the customer, on the scenario's channel (or `on`)
  | { say: string; on: Channel }
  | { confirm: true } // the customer taps Confirm (web chat)
  | { approve: Staff; reason?: string }
  | { whisper: Staff; text: string } // private guidance to the AI
  | { takeOver: Staff }
  | { staffSays: Staff; text: string }
  | { handBack: Staff; note?: string }
  | { event: string; summary: string; on: Channel }; // the business reports something; the AI may speak first

type Scenario = { title: string; channel: Channel; setup?: (world: any) => void; steps: Step[] };

/** Miss Temple ordered an umbrella this morning (a real order in the engine, placed through her own account). */
const umbrellaOrdered = (world: any) => {
  const r = world.session({ role: "customer", customer_id: "C-1001" }).call("place_order", {
    items: [{ sku: "OT-UMBR", qty: 1 }], delivery_method: "standard", payment: { method: "card", card_number: "4242424242424242" },
  });
  if (!r.ok) throw new Error("setup order failed: " + r.error.message);
};

const SCENARIOS: Record<string, Scenario> = {
  chat: {
    title: "Website chat",
    channel: "web",
    steps: [
      { say: "Hi! I keep leaving my umbrella at work and getting soaked on the way home. Have you got anything for that?" },
      { say: "Ha, that's exactly me. I'll take one. Normal delivery to my home address is fine." },
      { confirm: true },
    ],
  },
  email: {
    title: "Email",
    channel: "email",
    steps: [
      { say: "Hello,\n\nThe pen refills from my September order leak everywhere. Both of them have ruined a page of my notebook. I'd like my money back please.\n\nMiss Temple" },
      { whisper: HUDSON, text: "Leaking refills are a known fault with that batch. Make an exception to the 30-day window and refund the refills in full; I'll approve it." },
      { approve: HUDSON, reason: "Known fault with that batch of refills." },
    ],
  },
  text: {
    title: "Text message",
    channel: "sms",
    setup: umbrellaOrdered,
    steps: [
      { event: "order_delayed", on: "sms", summary: "The courier missed today's collection for order ORD-10695 (Miss Temple's umbrella), so standard delivery will now arrive on Friday 27 November instead of 25 to 26 November. Tell her before she has to ask." },
      { say: "Oh no, I really need it before Friday. Can you send it next day instead?" },
      { say: "Yes" },
    ],
  },
  phone: {
    title: "Phone call",
    channel: "voice",
    setup: umbrellaOrdered,
    steps: [
      { say: "Hi there, I ordered an umbrella from you this morning. When's it going to arrive?" },
      { say: "Ah, it's meant to rain all week. Could it come tomorrow instead?" },
      { say: "Yes please." },
      { say: "Yes, that's right." },
    ],
  },
  people: {
    title: "A colleague steps in",
    channel: "web",
    steps: [
      { say: "Is the Emergency Sandwich actually safe to keep in a desk drawer for months? Could I speak to a person about it?" },
      { takeOver: WELLER },
      { staffSays: WELLER, text: "Hello Miss Temple, Sam here. Honest answer: no. It's a real sandwich, made fresh when you order, and it wants eating within 48 hours. The case is the clever part: it keeps it from being squashed in a bag." },
      { handBack: WELLER, note: "Told her it's a real sandwich, eat within 48 hours, not for the drawer. See if there's anything else she needs." },
    ],
  },
};

const outDir = join(import.meta.dirname, "recordings");
mkdirSync(outDir, { recursive: true });

for (const name of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS)) {
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`No scenario called ${name}`);
  const world = await loadOverthought(process.env.OVERTHOUGHT_DIR ?? join(homedir(), "overthought"));
  sc.setup?.(world);
  const state = (world as any).state;
  const before = state.audit.length;

  const ol = new OpenLine({
    store: memoryStore(),
    connector: overthoughtConnector(world),
    business: overthoughtBusiness(world),
    // As deployed: Sonnet for chat, text and email; Haiku with no thinking step on the phone, for speed.
    models: { default: anthropic({ model: "claude-sonnet-5-5" }), voice: anthropic({ model: "claude-haiku-5-5", fast: true }) },
    clock: () => new Date(state.now), // the shop's own clock
  });
  const entries: Entry[] = [];
  ol.onEntry((e) => entries.push(e));
  const key = sc.channel === "email" ? { email: "miss.temple@example.com" } : sc.channel === "web" ? { webId: `rec-${name}` } : { phone: "+447700900767" };
  const { conversation: c } = await ol.open(key, { name: "Miss Temple", ref: "C-1001" });

  const waiting = async (status: "awaiting_customer" | "awaiting_staff") => {
    const es = await ol.store.entries(c.id);
    const done = new Set(es.flatMap((e) => (e.type === "decision" ? [e.actionId] : [])));
    return es.find((e) => e.type === "action" && e.status === status && !done.has(e.actionId)) as Extract<Entry, { type: "action" }> | undefined;
  };

  console.log(`\n=== ${name}: ${sc.title}`);
  for (const step of sc.steps) {
    if ("event" in step) await ol.businessEvent(c.id, step.event, step.summary, { channel: step.on });
    else if ("say" in step) await ol.customerSays(c.id, "on" in step ? step.on : sc.channel, step.say);
    else if ("confirm" in step) { const a = await waiting("awaiting_customer"); if (a) await ol.decide(c.id, a.actionId, true, { kind: "customer" }); }
    else if ("approve" in step) { const a = await waiting("awaiting_staff"); if (a) await ol.decide(c.id, a.actionId, true, { kind: "staff", ...step.approve }, step.reason); }
    else if ("whisper" in step) await ol.staffNote(c.id, step.whisper, step.text);
    else if ("takeOver" in step) await ol.takeOver(c.id, step.takeOver);
    else if ("staffSays" in step) await ol.staffSays(c.id, step.staffSays, step.text);
    else if ("handBack" in step) await ol.handBack(c.id, step.handBack, step.note);
  }

  // What changed in the business's own records, straight from Overthought's audit log.
  const changes = state.audit.slice(before).filter((a: any) => a.ok && a.changes?.length).map((a: any) => ({ tool: a.tool, role: a.role, changes: a.changes }));
  const recording = { scenario: name, title: sc.title, channel: sc.channel, recordedAt: new Date().toISOString(), entries, changes, spentUsd: await ol.store.spendToday() };
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(recording, null, 2));
  for (const e of entries) {
    if (e.type === "message") console.log(`${e.by.kind === "ai" ? "AI" : e.by.kind === "staff" ? e.by.name : "Customer"} (${e.channel}): ${e.text}`);
    else if (e.type === "action") console.log(`  ⚙ ${e.title} [${e.status}]`);
    else if (e.type === "result") { if (!e.ok) console.log(`  ✗ ${e.summary}`); }
    else console.log(`  · ${e.type} ${"kind" in e ? e.kind : ""} ${"summary" in e ? e.summary.slice(0, 90) : ""}`);
  }
  console.log(`  changes in Overthought: ${changes.map((x: any) => x.tool).join(", ") || "none"}; $${recording.spentUsd.toFixed(3)}`);
}
