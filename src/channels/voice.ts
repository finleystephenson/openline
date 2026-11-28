// Phone calls, in and out, through Twilio ConversationRelay.
//
// How a call works:
//   1. Twilio rings this server's /twilio/voice; it answers with TwiML that opens a websocket to /twilio/relay.
//   2. Twilio turns the caller's speech into text and sends it as a "prompt" message.
//   3. OpenLine streams its reply back as "text" tokens, and Twilio speaks them as they arrive.
//      Streaming is the whole trick: the caller hears the first words before the reply is finished.
// Twilio does the speech both ways, so this server only ever handles text.
//
// The "call me" button rings the visitor through the send gate (a call is an outbound message like any other), then
// connects them to the same relay. A caller speaking in a live call is not gated: they are already on the line.

import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { Hono } from "hono";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { disclosureLine, spoken } from "../core/disclosure.ts";
import { TWILIO_GBP } from "../cost.ts";
import type { Runtime } from "../runtime.ts";
import { carryOver, conversationLimit, rememberLink, takeLink } from "./links.ts";
import { mask, validTwilioSignature } from "./twilio-api.ts";
import { clientIp, tooMany, ukMobile } from "./web.ts";

// Twilio's own British ElevenLabs voice, billed by Twilio inside the ConversationRelay minute. No ElevenLabs account needed.
const VOICE = { language: "en-GB", ttsProvider: "ElevenLabs", voice: "Fahco4VZzobUeiPqni1S" };
const USD_PER_GBP = 1 / 0.75;

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The first spoken line always names the business's AI assistant: it is built here, in code, not by the model. */
export function relayTwiml(publicUrl: string, businessName: string, disclosure?: string): string {
  const greeting = `Hello, you've reached ${businessName}. ${spoken(disclosureLine(businessName, disclosure))} How can I help?`;
  const wss = publicUrl.replace(/^https:/, "wss:") + "/twilio/relay";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><ConversationRelay url="${attr(wss)}" welcomeGreeting="${attr(greeting)}" language="${VOICE.language}" ttsProvider="${VOICE.ttsProvider}" voice="${VOICE.voice}" interruptible="any" hints="${attr(businessName)}" /></Connect></Response>`;
}

const CallMe = z.object({ webId: z.string().uuid(), phone: z.string().max(20), consent: z.literal(true) });
const callMeToday = new Map<string, string>(); // phone -> day; one "call me" per number per day

export function voiceRoutes(app: Hono, rt: Runtime) {
  const { business } = rt.settings;

  // Inbound call: Twilio asks what to do, and gets the relay TwiML back.
  app.post("/twilio/voice", async (c) => {
    const t = rt.twilio;
    if (!t) return c.text("Twilio isn't configured", 503);
    const params = new URLSearchParams(await c.req.text());
    if (!validTwilioSignature(t.token, t.publicUrl + "/twilio/voice", params, c.req.header("x-twilio-signature") ?? null)) return c.text("Bad signature", 401);
    return c.body(relayTwiml(t.publicUrl, business.name, rt.settings.business.disclosure), 200, { "Content-Type": "text/xml" });
  });

  // "Call me": the visitor gives a UK mobile and ticks consent, and the line rings them straight away.
  app.post("/api/call-me", async (c) => {
    if (!rt.twilio) return c.json({ error: "Calls aren't switched on here." }, 503);
    const body = CallMe.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "A UK mobile number and consent are needed." }, 400);
    const phone = ukMobile(body.data.phone);
    if (!phone) return c.json({ error: "Please use a UK mobile number (07…)." }, 400);
    if (tooMany("call-me:" + clientIp((n) => c.req.header(n)), 3)) return c.json({ error: "That's the limit for now." }, 429);
    const today = new Date().toISOString().slice(0, 10);
    if (callMeToday.get(phone) === today) return c.json({ error: "We've already called this number today." }, 429);
    if ((await rt.store.spendToday()) >= rt.settings.dailySpendUsd) return c.json({ error: "The demo is resting until tomorrow." }, 429);

    const { customer: web } = await rt.openline.open({ webId: body.data.webId });
    const target = (await rt.store.customer({ phone })) ?? (await rt.store.createCustomer({ phone }));
    // They asked for this call, so it is a service call. The consent record says exactly what they agreed to.
    rt.store.recordInbound(target.id, "web");
    rt.store.recordConsent({ contactId: target.id, channel: "call", basis: "consent", coversAutomatedCalls: true, source: "website call-me form", wording: "Ticked: ring me now (an AI assistant will speak)" });
    rememberLink(phone, web.id);
    const r = await rt.gate.propose({ channel: "call", contactId: target.id, kind: "service", author: { kind: "system" }, body: "Call-me request from the website." });
    if (r.status === "sent") {
      callMeToday.set(phone, today);
      console.log("[call-me] calling %s", mask(phone));
      return c.json({ ok: true });
    }
    if (r.status === "pending_approval") return c.json({ ok: true, queued: true });
    return c.json({ error: r.status === "blocked" ? "That number can't be called." : "The call couldn't be placed just now." }, r.status === "blocked" ? 400 : 502);
  });
}

/** Accepts ConversationRelay websockets on /twilio/relay, after checking they really come from Twilio. */
export function attachRelay(server: Server, rt: Runtime) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const t = rt.twilio;
    if (!t || !req.url?.startsWith("/twilio/relay")) { socket.destroy(); return; }
    // Twilio signs the handshake URL. The docs don't say whether as wss:// or https://, so accept either.
    const sig = (req.headers["x-twilio-signature"] as string | undefined) ?? null;
    const httpsUrl = t.publicUrl + req.url;
    const ok = [httpsUrl, httpsUrl.replace(/^https:/, "wss:")].some((u) => validTwilioSignature(t.token, u, new URLSearchParams(), sig));
    if (!ok) { console.warn("[voice] rejected a websocket with a bad signature"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => callSession(ws, rt));
  });
}

function callSession(ws: WebSocket, rt: Runtime) {
  const { business } = rt.settings;
  let conversationId = "", started = Date.now();
  let busy: Promise<void> = Promise.resolve(); // one reply at a time, in order
  let interrupted = false;
  const say = (token: string, last: boolean) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: "text", token, last }));
  const hangUp = (afterMs: number) => setTimeout(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: "end" })), afterMs);

  // The cost cap applies to calls too: a call can't run past the profile's limit.
  const cutoff = setTimeout(() => {
    say(`I'm afraid that's the time limit for this call.${business.bookingUrl ? " You can book a call with " + business.ownerName + " from the website." : ""} Goodbye.`, true);
    hangUp(9000);
  }, business.limits.maxCallSeconds * 1000);

  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw)) as Record<string, string | boolean>;
    if (msg.type === "setup") {
      busy = busy.then(async () => {
        // On a "call me" call Twilio is ringing the customer, so they are the "to" number, not the "from".
        const outbound = String(msg.direction ?? "").startsWith("outbound");
        const caller = String(outbound ? msg.to : msg.from);
        const { customer, conversation } = await rt.openline.open({ phone: caller });
        const web = takeLink(caller);
        if (web) await carryOver(rt, web, conversation);
        if (!outbound) rt.store.recordInbound(customer.id, "voice");
        conversationId = conversation.id;
        started = Date.now();
        console.log("[voice] call with %s", mask(caller));
        // Twilio speaks the greeting; record it so the AI doesn't introduce itself again.
        await rt.openline.greet(conversation.id, "voice", `Hello, you've reached ${business.name}. ${disclosureLine(business.name, rt.settings.business.disclosure)} How can I help?`);
        if (await conversationLimit(rt, conversation)) { say("Sorry, that's the limit for now. Goodbye.", true); hangUp(5000); }
      });
    } else if (msg.type === "prompt" && msg.last) {
      const text = String(msg.voicePrompt ?? "").trim();
      if (!text) return;
      const heard = Date.now();
      busy = busy.then(async () => {
        if (!conversationId) return;
        interrupted = false;
        let firstWord = 0;
        try {
          const r = await rt.openline.customerSays(conversationId, "voice", text, (d) => {
            if (!firstWord) firstWord = Date.now() - heard;
            if (!interrupted) say(d, false); // once interrupted, stop talking over the caller
          });
          say("", true);
          console.log("[voice] first words %d ms, whole reply %d ms", firstWord, Date.now() - heard);
          // Leave time for the goodbye to be spoken before hanging up (about 15 characters a second).
          if (r.endCall) hangUp(Math.min(10_000, 1500 + r.reply.length * 65));
        } catch (err) {
          console.error("[voice] turn failed", err);
          say("Sorry, I'm having trouble right now. Please try again later.", true);
        }
      });
    } else if (msg.type === "interrupt") {
      interrupted = true;
    } else if (msg.type === "error") {
      console.error("[voice] Twilio reported: %s", msg.description);
    }
  });

  ws.on("close", () => {
    clearTimeout(cutoff);
    const minutes = Math.max(1, Math.ceil((Date.now() - started) / 60_000));
    void rt.store.addSpend(minutes * TWILIO_GBP.voicePerMinute * USD_PER_GBP);
  });
}
