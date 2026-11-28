// Starts OpenLine: one small web server for every channel.
//   GET  /                 the demo page with the chat box
//   POST /api/chat         website chat (streamed reply)
//   POST /api/text-me      text the visitor so they can carry on by text
//   POST /agent/v1/ask, /agent/v1/request   for customers' AI assistants (see docs/agents.md); GET /llms.txt, /business.jsonld
//   POST /api/call-me      ring the visitor
//   POST /twilio/sms       inbound texts (from Twilio)
//   POST /twilio/voice     inbound calls (from Twilio)
//   WS   /twilio/relay     the live call itself (from Twilio)
//   POST /gate/v1/check, /gate/v1/record   the send gate for other tools (see docs/gate-api.md)
//   (IMAP)                 inbound email, read from the business mailbox (see docs/email.md)
//   GET  /health           for the host's uptime check
//   GET  /staff            the staff workspace (see docs/staff.md), with its JSON under /staff/api
// Everything that leaves for a real person goes through the send gate (src/core/gate.ts), built in runtime.ts.

import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { smsRoutes } from "./channels/sms.ts";
import { agentRoutes } from "./channels/agent.ts";
import { attachRelay, voiceRoutes } from "./channels/voice.ts";
import { gateApiRoutes, GateKeys } from "./gate-api.ts";
import { emailRoutes, handleEmail } from "./channels/email.ts";
import { startMailbox } from "./channels/email-imap.ts";
import { webRoutes } from "./channels/web.ts";
import { createRuntime } from "./runtime.ts";
import { StaffAuth } from "./staff/auth.ts";
import { staffRoutes } from "./staff/routes.ts";
import { seedDemo } from "./staff/seed.ts";

const rt = createRuntime();
// Without a model the AI can't answer, but the staff workspace and the agent channel still work, so start anyway.
if (!rt.hasModel) console.error("No ANTHROPIC_API_KEY in .env, so the AI won't answer. The staff workspace still works (see .env.example).");

// The owner is the first member of staff; more are added from the terminal (pnpm staff add "Name").
const staffAuth = new StaffAuth(rt.settings.env.DATABASE_PATH);
if (!staffAuth.list().length) staffAuth.add(rt.settings.business.ownerName);
const seeded = await seedDemo(rt, staffAuth);

const app = new Hono();
app.use(secureHeaders());
app.get("/", (c) => c.html(readFileSync("public/index.html", "utf8")));
app.get("/health", async (c) => c.json({ ok: true, spentTodayUsd: Number((await rt.store.spendToday()).toFixed(4)), paused: rt.state.paused }));
webRoutes(app, rt);
agentRoutes(app, rt);
smsRoutes(app, rt);
emailRoutes(app, rt);
voiceRoutes(app, rt);
staffRoutes(app, rt, { auth: staffAuth });
gateApiRoutes(app, rt, { keys: new GateKeys(rt.settings.env.DATABASE_PATH) });

// When the AI asks for a person, text the owner (a configured number; the model never chooses who).
rt.openline.onEntry((e) => {
  if (e.type !== "event" || e.kind !== "person_requested") return;
  const d = (e.data ?? {}) as { reason?: string; summary?: string };
  void rt.gate.notifyStaff(`${rt.settings.business.name}: someone needs a person.\nWhy: ${d.reason ?? "?"}\n${d.summary ?? ""}\nReply to this text to answer them.`);
});

// The outbox sweep: a message a stopped process left "sending" is marked failed and uncertain, never re-sent (gate.ts).
const sweep = () => rt.gate.recoverStuckSends().catch((e) => console.error("[outbox] sweep failed", e));
void sweep();
setInterval(sweep, 60_000).unref();

// Texts and emails a previous run took in but didn't finish are answered now (see src/core/inbox.ts).
const requeued = rt.inbox.recover();
if (requeued) console.log(`Inbox: ${requeued} message(s) interrupted by the last shutdown are being answered now.`);

const server = serve({ fetch: app.fetch, port: rt.settings.env.PORT }, (info) => {
  const { env, business } = rt.settings;
  console.log(`OpenLine for ${business.name} on http://localhost:${info.port}`);
  console.log(`Staff workspace: http://localhost:${info.port}/staff (sign in as ${staffAuth.list().map((s) => s.name).join(" or ")}; a code appears here)${seeded ? ". Demo conversations added (OPENLINE_DEMO=0 skips them)." : ""}`);
  console.log(`Models: ${env.OPEN_LINE_MODEL} (web, text), ${env.OPEN_LINE_VOICE_MODEL} (phone). Text and phone: ${rt.twilio ? "on" : "off (set TWILIO_* and PUBLIC_URL in .env)"}. Sending ${rt.state.paused ? "PAUSED" : "on"}.`);
});
attachRelay(server as Server, rt);
// Email in: only when a mailbox is configured. Answers still go out through the gate and SMTP.
if (rt.email.imap) {
  startMailbox(rt.email.imap, (raw) => handleEmail(rt, raw).catch((e) => console.error("[email] failed", e)));
  console.log(`Email: reading ${rt.email.imap.user}; sending ${rt.email.smtp ? "by SMTP through the gate" : "is off (set SMTP_*), so approved emails are for you to send"}.`);
}
