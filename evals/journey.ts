// A live end-to-end journey: real model, real Overthought engine. Prints the timeline as staff would see it.
// Usage: pnpm journey "message one" "message two" ...   (OVERTHOUGHT_DIR defaults to ~/overthought)
// The customer is signed in as an existing Overthought customer and confirms whatever they're asked to confirm.

import { homedir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "../src/runtime.ts";
import { loadSettings } from "../src/settings.ts";
import { overthoughtBusiness } from "../examples/overthought/business.ts";
import { loadOverthought, overthoughtConnector } from "../examples/overthought/connector.ts";

const world = await loadOverthought(process.env.OVERTHOUGHT_DIR ?? join(homedir(), "overthought"));
const orders = () => (world as unknown as { state: { orders: { id?: string; number?: string; customer_id: string }[] } }).state.orders;
const ordersBefore = orders().length;

// The same runtime as the server, with Overthought's business and connector, and a scratch database. Twilio is off, so
// nothing can be sent to anyone.
const env: Record<string, string | undefined> = { ...process.env, DATABASE_PATH: ":memory:" };
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_NUMBER", "PUBLIC_URL", "HANDOVER_PHONE"]) delete env[k];
const rt = createRuntime(loadSettings(env), { connector: overthoughtConnector(world), profile: overthoughtBusiness(world) });
if (!rt.hasModel) throw new Error("Set ANTHROPIC_API_KEY in .env first.");
const ol = rt.openline;
ol.onEntry((e) => {
  if (e.type === "message") console.log(`${e.by.kind === "ai" ? "AI" : e.by.kind}: ${e.text}`);
  else if (e.type === "action") console.log(`  ⚙ ${e.title} [${e.status}] ${JSON.stringify(e.input).slice(0, 160)}`);
  else if (e.type === "result") console.log(`  ${e.ok ? "✓" : "✗"} ${e.ok ? JSON.stringify(e.data).slice(0, 160) : e.summary}`);
  else console.log(`  · ${e.type}: ${JSON.stringify(e).slice(0, 140)}`);
});

const { conversation } = await ol.open({ webId: "journey" }, { name: "Miss Temple", ref: "C-1001" });
const script = process.argv.slice(2);
for (const text of script.length ? script : ["Hi! I keep losing umbrellas at work. Have you got something for that? Send one to my usual address, standard delivery."]) {
  console.log(`\nCustomer: ${text}`);
  await ol.customerSays(conversation.id, "web", text);
  // Tap Confirm on anything waiting for the customer, as a person would (at most three in a row).
  for (let i = 0; i < 3; i++) {
    const entries = await ol.store.entries(conversation.id);
    const decided = new Set(entries.flatMap((e) => (e.type === "decision" ? [e.actionId] : [])));
    const next = entries.find((e) => e.type === "action" && e.status === "awaiting_customer" && !decided.has(e.actionId));
    if (!next || next.type !== "action") break;
    console.log(`\n[customer taps Confirm on "${next.title}"]`);
    await ol.decide(conversation.id, next.actionId, true, { kind: "customer" });
  }
}

const made = orders().slice(ordersBefore);
console.log(`\nOrders created in Overthought: ${made.length}${made.length ? ` (${made.map((o) => `${o.number ?? o.id} for ${o.customer_id}`).join(", ")})` : ""}`);
console.log(`Spent: $${(await ol.store.spendToday()).toFixed(4)}`);
