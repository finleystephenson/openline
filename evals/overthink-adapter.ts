// Runs OpenLine as an Overthink "command" product, so `overthink test` can test it (docs/tested-in-overthink.md).
// Overthink sends one JSON turn per line on stdin and reads one JSON answer per line on stdout (stderr is for us).
//
// What this is and isn't: it is OpenLine's real core, prompt, model and send gate answering as the business Overthink
// describes (the instructions Overthink sends become the facts the AI may state). It does NOT use Overthink's business
// tools: OpenLine's own tools (hand over to a person, save an enquiry) have no Overthink equivalent, so this product
// answers in words and is judged on what it says. Twilio and SMTP are switched off, so nothing is sent to anyone.

import { createInterface } from "node:readline";
import { createRuntime } from "../src/runtime.ts";
import { loadSettings } from "../src/settings.ts";
import { defineBusiness } from "../src/core/business.ts";
import type { Connector } from "../src/core/ports.ts";

const env: Record<string, string | undefined> = { ...process.env, DATABASE_PATH: ":memory:" };
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_NUMBER", "PUBLIC_URL", "HANDOVER_PHONE", "SMTP_HOST", "IMAP_HOST", "WHATSAPP_ACCESS_TOKEN"]) delete env[k];

// No business tools: the connector offers nothing.
const noTools: Connector = { name: "none", tools: async () => [], call: async () => ({ ok: false, error: { code: "unknown_tool", message: "No such tool." } }) };

let rt: ReturnType<typeof createRuntime> | undefined;
let name = "";
const sessions = new Map<string, { conversationId: string; done: number }>();
let spent = 0;

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const turn = JSON.parse(line);
  try {
    if (!rt) {
      name = turn.business.name;
      const profile = defineBusiness({ name, knowledge: turn.business.instructions, policy: {}, limits: { dailySpendUsd: 2, messagesPerConversation: 40 } });
      rt = createRuntime(loadSettings(env), { connector: noTools, profile });
    }
    const users = (turn.conversation as { role: string; content?: string }[]).filter((m) => m.role === "user");
    let s = sessions.get(turn.session_id);
    if (!s) {
      const { conversation } = await rt.openline.open({ webId: String(turn.session_id) }, { name: turn.who?.name });
      s = { conversationId: conversation.id, done: 0 };
      sessions.set(turn.session_id, s);
    }
    // Overthink sends the whole conversation each turn; OpenLine keeps its own, so give it only the new customer message.
    let reply = "";
    for (const m of users.slice(s.done)) {
      reply = (await rt.openline.customerSays(s.conversationId, "web", m.content ?? "")).reply;
    }
    s.done = users.length;
    const total = await rt.store.spendToday();
    const cost = total - spent;
    spent = total;
    process.stdout.write(JSON.stringify({ reply, usage: { cost } }) + "\n");
  } catch (e) {
    console.error(String(e));
    process.stdout.write(JSON.stringify({ reply: null, error: String((e as Error).message) }) + "\n");
  }
}
