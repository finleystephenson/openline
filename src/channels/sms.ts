// Text messages. Twilio POSTs each inbound text here.
//
// Each text is saved to the inbox (core/inbox.ts) before Twilio is answered, so a crash can't lose it, and Twilio
// retrying the same MessageSid adds nothing. Twilio is answered at once with an empty reply; the AI's answer is sent
// afterwards as its own text, through the send gate. Why: Twilio gives a webhook 15 seconds, and a reply that has to
// take an action can take longer. Texts one sender sends a few seconds apart are answered together, once.
//
// The owner can answer a customer who needs a person by replying to the handover text: that takes over the
// conversation and the owner's words go to the customer. "BACK" hands it back to the AI; PAUSE and RESUME are the kill switch.
// "YES <code>" / "NO <code> <reason>" answer an approval request the owner was texted (SendGate.requestApproval).

import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { carryOver, conversationLimit, takeLink } from "./links.ts";
import { mask, validTwilioSignature } from "./twilio-api.ts";
import { GateError, normalisePhone, textApprovalCode, type Human } from "../core/gate.ts";
import type { InboundEvent } from "../core/inbox.ts";
import type { Runtime } from "../runtime.ts";

// Twilio handles these keywords itself (it stops sending to the number and replies). We record it too, so the
// suppression list is ours and holds across every channel.
const OPT_OUT = /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$/i;
/** The owner's answer to an approval text: YES or NO, the six-character code, and (for NO) a reason. */
const APPROVAL_REPLY = /^(yes|no)\s+([0-9a-f]{6})\b\s*([\s\S]*)$/i;
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

export function smsRoutes(app: Hono, rt: Runtime) {
  app.post("/twilio/sms", async (c) => {
    const t = rt.twilio;
    if (!t) return c.text("Twilio isn't configured", 503);
    const params = new URLSearchParams(await c.req.text());
    if (!validTwilioSignature(t.token, t.publicUrl + "/twilio/sms", params, c.req.header("x-twilio-signature") ?? null)) return c.text("Bad signature", 401);
    const from = params.get("From") ?? "";
    const body = (params.get("Body") ?? "").trim();
    // Twilio always sends a MessageSid; without one (a hand-made request) the text still gets in, just without de-duplication.
    if (from && body) rt.inbox.receive({ channel: "sms", providerId: params.get("MessageSid") || `local-${randomUUID()}`, sender: normalisePhone(from), text: body });
    return c.body(EMPTY_TWIML, 200, { "Content-Type": "text/xml" });
  });
}

/** One text, through the inbox, as if Twilio had sent it. Resolves when it has been handled. For tests and scripts. */
export function handleText(rt: Runtime, from: string, body: string): Promise<string | undefined> {
  return rt.inbox.receive({ channel: "sms", providerId: `local-${randomUUID()}`, sender: normalisePhone(from), text: body.trim() }).done;
}

/**
 * One inbox run: every text one number sent within the batching window, oldest first. Owner commands and STOP are
 * handled one by one; the rest go to the AI together and get one reply. Safe to run again on the same events after a
 * restart: texts already on the timeline aren't added twice, and the reply's dedupe key stops a second send.
 */
export async function handleTexts(rt: Runtime, from: string, events: InboundEvent[]): Promise<string[]> {
  const { env } = rt.settings;
  const isOwner = !!env.HANDOVER_PHONE && from === normalisePhone(env.HANDOVER_PHONE);
  const results: string[] = events.map(() => "");
  const forAi: InboundEvent[] = [];
  for (const [i, e] of events.entries()) {
    if (e.appended) { forAi.push(e); continue; } // on the timeline already, from a run that was interrupted
    if (isOwner && (await ownerText(rt, from, e.text, e.id))) { results[i] = "owner"; continue; }
    if (OPT_OUT.test(e.text)) {
      rt.gate.optOut({ address: from, channel: "all", reason: "texted " + e.text.trim().toUpperCase(), source: "sms" });
      console.log("[sms] opt-out recorded for %s", mask(from));
      results[i] = "opted_out";
      continue;
    }
    forAi.push(e);
  }
  if (!forAi.length) return results;

  const { customer, conversation } = await rt.openline.open({ phone: from });
  const web = takeLink(from);
  if (web) await carryOver(rt, web, conversation);
  rt.store.recordInbound(customer.id, "sms");

  const fresh = forAi.filter((e) => !e.appended);
  const limit = await conversationLimit(rt, conversation);
  const turn = limit ? null
    : fresh.length ? await rt.openline.customerBatch(conversation.id, "sms", fresh.map((e) => e.text), () => rt.store.markInboundAppended(fresh.map((e) => e.id)))
    : await rt.openline.catchUp(conversation.id, "sms");
  const reply = limit ?? turn?.reply ?? "";
  let outcome = "no_reply"; // a person is leading this conversation
  if (reply) {
    // Keyed on the batch's newest text: one reply per batch, however many times the batch is run.
    const r = await rt.gate.propose({ channel: "sms", contactId: customer.id, conversationId: conversation.id, kind: "service", body: reply, author: { kind: "ai" }, dedupeKey: `reply:sms:${forAi.at(-1)!.id}` });
    if (r.status !== "sent") console.log("[sms] reply to %s not sent: %s", mask(from), r.status);
    outcome = r.status;
  }
  for (const [i, e] of events.entries()) if (forAi.includes(e)) results[i] = outcome;
  return results;
}

/** The owner's own texts. Returns true if it was handled as a command or a reply to a customer. */
async function ownerText(rt: Runtime, from: string, body: string, eventId: number): Promise<boolean> {
  const { business } = rt.settings;
  const cmd = body.trim().toLowerCase();
  if (cmd === "pause" || cmd === "resume") {
    rt.state.paused = cmd === "pause";
    await rt.gate.notifyStaff(rt.state.paused ? "Sending is paused. Nothing will go out until you text RESUME." : "Sending is back on.");
    return true;
  }
  const decision = APPROVAL_REPLY.exec(body.trim());
  if (decision) {
    await ownerDecides(rt, decision[1].toLowerCase() === "yes", decision[2].toLowerCase(), decision[3].trim());
    return true;
  }
  // The most recent conversation that is waiting for, or already with, a person.
  const open = await rt.store.listConversations({ status: "open", limit: 50 });
  const target = open.find((c) => c.attention || c.lead === "staff");
  if (!target) return false; // nothing to answer: the owner's text is treated like anyone else's, so they can test the assistant
  const staff = { id: "staff:owner", name: business.ownerName };
  if (cmd === "back") {
    await rt.openline.handBack(target.id, staff);
    await rt.gate.notifyStaff("Handed back to the assistant.");
    return true;
  }
  if (target.lead !== "staff") await rt.openline.takeOver(target.id, staff, "the owner replied by text");
  await rt.openline.staffSays(target.id, staff, body);
  const contact = await rt.store.getCustomer(target.customerId);
  if (!contact.phone) {
    await rt.gate.notifyStaff("That customer is on the website chat and hasn't given a number, so a text can't reach them.");
    return true;
  }
  // The owner wrote it, so it counts as approved by them; the gate still checks opt-outs, caps and the rest.
  const r = await rt.gate.propose({
    channel: "sms", contactId: contact.id, conversationId: target.id, kind: "service", body: `${business.ownerName}: ${body}`,
    author: { kind: "staff", id: staff.id, name: staff.name }, dedupeKey: `owner:sms:${eventId}`,
  });
  if (r.status !== "sent") await rt.gate.notifyStaff(`That reply wasn't sent (${r.status}${r.status === "blocked" ? ": " + r.decision.reasons.map((x) => x.code).join(", ") : ""}).`);
  return true;
}

/**
 * The owner approves or rejects, by text, a message they were sent in full. Only messages whose approval text went to
 * them can be answered this way (so they have seen the exact words), and the code is the start of that text's hash.
 * The decision is recorded as the owner's: a person, on their own phone, not the assistant that asked.
 */
async function ownerDecides(rt: Runtime, approve: boolean, code: string, reason: string): Promise<void> {
  const owner: Human = { kind: "staff", id: "staff:owner", name: rt.settings.business.ownerName };
  const matches = rt.store.listApprovals({ status: "pending", limit: 500 }).filter((a) => textApprovalCode(a) === code && rt.gate.textedForApproval(a.id));
  if (matches.length !== 1) {
    await rt.gate.notifyStaff(matches.length ? "Two waiting messages share that code. Please decide in the staff workspace." : "No waiting message has that code. It may have been decided already.");
    return;
  }
  const a = matches[0];
  try {
    if (!approve) {
      rt.gate.reject(a.id, owner, reason || "rejected by text");
      await rt.gate.notifyStaff("Rejected. It won't be sent.");
      return;
    }
    const r = await rt.gate.approve(a.id, owner, a.hash);
    await rt.gate.notifyStaff(r.status === "sent" ? "Approved and sent." : r.status === "blocked" ? `Approved, but the send gate stopped it: ${r.decision.reasons.map((x) => x.code).join(", ")}.` : `Approved; status ${r.status}.`);
  } catch (e) {
    await rt.gate.notifyStaff(e instanceof GateError ? e.message : "That didn't work. Please decide in the staff workspace.");
  }
}
