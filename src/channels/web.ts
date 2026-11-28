// Website chat, plus the "text me" button that carries a web conversation over to the visitor's phone.
//
// Chat replies stream back as server-sent events: the browser POSTs a message and reads the reply as it's written.
// Simpler than a websocket (nothing to keep open between messages) and it works through any proxy.
// When a member of staff takes over, their messages reach the open chat by polling GET /api/chat/history, which
// also restores the conversation when the page is reloaded.

import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { conversationLimit, rememberLink } from "./links.ts";
import type { Runtime } from "../runtime.ts";

const Chat = z.object({ webId: z.string().uuid().optional(), text: z.string().trim().min(1).max(1000) });
const TextMe = z.object({ webId: z.string().uuid(), phone: z.string().max(20), consent: z.literal(true) });

// Per-address limit as well as per-visitor, because clearing the browser's storage makes a new visitor.
// In memory is fine: it only needs to survive as long as the abuse would.
const hits = new Map<string, number[]>();
export function tooMany(key: string, perHour: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > perHour;
}

/** UK numbers only for the demo (texts abroad cost more). Accepts 07… or +447… and returns +447…. */
export function ukMobile(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, "");
  const e164 = digits.startsWith("07") ? "+44" + digits.slice(1) : digits;
  return /^\+447\d{9}$/.test(e164) ? e164 : null;
}

export const clientIp = (h: (n: string) => string | undefined): string => h("cf-connecting-ip") ?? h("x-forwarded-for")?.split(",")[0] ?? "local";

export function webRoutes(app: Hono, rt: Runtime) {
  const { business } = rt.settings;
  const fallback = business.bookingUrl ? ` You can book a call with ${business.ownerName}: ${business.bookingUrl}` : "";

  app.post("/api/chat", async (c) => {
    const body = Chat.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Send { text } of up to 1,000 characters." }, 400);
    const ip = clientIp((n) => c.req.header(n));
    const webId = body.data.webId ?? crypto.randomUUID();
    const { customer, conversation } = await rt.openline.open({ webId });
    rt.store.recordInbound(customer.id, "web");
    const limit = tooMany(ip, 40) ? `That's a lot of messages from one place.${fallback}` : await conversationLimit(rt, conversation);

    return streamSSE(c, async (sse) => {
      await sse.writeSSE({ event: "id", data: webId });
      if (limit) {
        await sse.writeSSE({ event: "text", data: JSON.stringify(limit) });
        await sse.writeSSE({ event: "done", data: "{}" });
        return;
      }
      // Writes are chained so pieces of the reply can't overtake each other.
      let chain = Promise.resolve();
      try {
        const before = (await rt.store.entries(conversation.id)).at(-1)?.id ?? 0;
        await rt.openline.customerSays(conversation.id, "web", body.data.text, (d) => {
          chain = chain.then(() => sse.writeSSE({ event: "text", data: JSON.stringify(d) }));
        });
        await chain;
        // The page shows a note when a person was asked for ("hand_over" is the name it has always looked for).
        const asked = (await rt.store.entries(conversation.id, before)).some((e) => e.type === "event" && e.kind === "person_requested");
        // "lead: staff" tells the page a person is answering, so it waits for their reply instead of the AI's.
        const lead = (await rt.store.getConversation(conversation.id)).lead;
        await sse.writeSSE({ event: "done", data: JSON.stringify({ tools: asked ? ["hand_over"] : [], lead, spentToday: await rt.store.spendToday() }) });
      } catch (err) {
        console.error("[web] turn failed", err);
        await chain;
        await sse.writeSSE({ event: "error", data: JSON.stringify(`Sorry, something went wrong on our side.${fallback}`) });
      }
    });
  });

  // The visitor's own chat, for reloading the page and for staff replies while a person has taken over. The web id
  // (a random UUID kept in the visitor's browser) is the only key, so nobody can read another visitor's chat. Only
  // what the visitor can already see is returned: website messages, staff replies and who is answering. No notes, no
  // events, no other channels. Staff are shown by first name, "Sam from Harbour Garage", and the AI as the AI.
  app.get("/api/chat/history", async (c) => {
    const webId = z.string().uuid().safeParse(c.req.query("webId"));
    const after = Math.max(0, Math.floor(Number(c.req.query("after") ?? 0)) || 0);
    if (!webId.success) return c.json({ error: "Send the chat's id." }, 400);
    if (tooMany("history:" + clientIp((n) => c.req.header(n)), 3000)) return c.json({ error: "Slow down." }, 429);
    const customer = await rt.store.customer({ webId: webId.data });
    const conv = customer ? await rt.store.openConversation(customer.id) : null;
    if (!conv) return c.json({ items: [], last: after, lead: "ai" });
    const from = (name: string) => `${name.split(" ")[0]} from ${business.name}`;
    const es = await rt.store.entries(conv.id, after);
    type Item = { id: number; kind: "customer" | "ai" | "staff" | "joined" | "left"; text?: string; from?: string };
    const items = es.flatMap((e): Item[] => {
      if (e.type === "message" && e.by.kind === "staff") return [{ id: e.id, kind: "staff", from: from(e.by.name), text: e.text }];
      if (e.type === "message" && e.channel === "web") return [{ id: e.id, kind: e.by.kind === "customer" ? "customer" : "ai", text: e.text }];
      if (e.type === "lead") return [{ id: e.id, kind: e.to === "staff" ? "joined" : "left", from: e.by.kind === "staff" ? from(e.by.name) : business.name }];
      return [];
    });
    return c.json({ items, last: es.at(-1)?.id ?? after, lead: conv.lead });
  });

  // "Text me": the visitor gives their mobile and ticks consent; the line texts them so they can carry on by text.
  // The web visitor and the phone number are only joined when they reply from it, which proves the number is theirs.
  app.post("/api/text-me", async (c) => {
    const body = TextMe.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "A UK mobile number and consent are needed." }, 400);
    const phone = ukMobile(body.data.phone);
    if (!phone) return c.json({ error: "Please use a UK mobile number (07…)." }, 400);
    if (tooMany("text-me:" + clientIp((n) => c.req.header(n)), 3)) return c.json({ error: "That's the limit for now." }, 429);

    const { customer: web } = await rt.openline.open({ webId: body.data.webId });
    const target = (await rt.store.customer({ phone })) ?? (await rt.store.createCustomer({ phone }));
    // The visitor asked us to text them, so this is a service message; the form's tick is recorded as consent.
    rt.store.recordInbound(target.id, "web");
    rt.store.recordConsent({ contactId: target.id, channel: "sms", basis: "consent", source: "website text-me form", wording: "Ticked: text me so we can carry on this chat" });
    rememberLink(phone, web.id);
    const r = await rt.gate.propose({
      channel: "sms", contactId: target.id, kind: "service", author: { kind: "system" },
      body: `Hi, I'm the AI assistant for ${business.name}, carrying on the chat from the website. Reply here any time. Reply STOP to opt out.`,
    });
    if (r.status === "sent") return c.json({ ok: true });
    if (r.status === "pending_approval") return c.json({ ok: true, queued: true });
    return c.json({ error: r.status === "blocked" ? "That number can't be texted." : "The text couldn't be sent just now." }, r.status === "blocked" ? 400 : 502);
  });
}
