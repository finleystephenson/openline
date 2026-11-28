// Small helpers the channels share: the per-conversation limit, and carrying a website chat over to a phone.

import type { Runtime } from "../runtime.ts";
import { normalisePhone } from "../core/gate.ts";
import type { Conversation } from "../core/types.ts";

/** What to say when a conversation has used up its allowance, or null if it can continue. The owner testing is exempt. */
export async function conversationLimit(rt: Runtime, conv: Conversation): Promise<string | null> {
  const { business, env } = rt.settings;
  const contact = await rt.store.getCustomer(conv.customerId);
  if (env.HANDOVER_PHONE && contact.phone && normalisePhone(contact.phone) === normalisePhone(env.HANDOVER_PHONE)) return null;
  const said = (await rt.store.entries(conv.id)).filter((e) => e.type === "message" && e.by.kind === "customer").length;
  if (said < business.limits.messagesPerConversation) return null;
  return `That's the limit for one conversation here.${business.bookingUrl ? ` To keep talking, book a call with ${business.ownerName}: ${business.bookingUrl}` : ""}`;
}

// A web visitor who asks to be texted or called is only joined to that number once they reply from it (which proves
// the number is theirs). In memory is enough: the claim only needs to last as long as the visitor's patience.
const pending = new Map<string, { webCustomerId: string; at: number }>();
const DAY = 86_400_000;

export function rememberLink(phone: string, webCustomerId: string): void {
  pending.set(normalisePhone(phone), { webCustomerId, at: Date.now() });
}

export function takeLink(phone: string): string | null {
  const key = normalisePhone(phone);
  const l = pending.get(key);
  pending.delete(key);
  return l && Date.now() - l.at < DAY ? l.webCustomerId : null;
}

/** Copies the visitor's recent web messages into the new conversation so the AI can carry on where they left off. */
export async function carryOver(rt: Runtime, webCustomerId: string, into: Conversation): Promise<void> {
  if ((await rt.store.entries(into.id)).length > 0) return;
  const web = await rt.store.openConversation(webCustomerId);
  if (!web) return;
  const msgs = (await rt.store.entries(web.id)).filter((e) => e.type === "message" && (e.by.kind === "customer" || e.by.kind === "ai")).slice(-10);
  for (const m of msgs) if (m.type === "message") await rt.store.append(into.id, { type: "message", by: m.by, channel: m.channel, text: m.text });
}
