// Email in. Each inbound message becomes a turn in the customer's conversation, exactly like a text, and the AI's
// reply goes out through the send gate over SMTP (channels/email-smtp.ts), so it is approved, disclosed and audited.
//
// An inbound email is a stranger's input. Before the AI sees any of it:
//   - mail we have already taken in (same Message-ID, kept in the inbox) is dropped, so a re-delivered message never gets a second answer
//   - machine mail (auto-replies, out-of-office, bounces, lists, our own address) is recorded and never answered, so two
//     auto-responders can't loop, and it doesn't count as the customer writing to us
//   - mail whose sender the provider did not verify is not answered (EMAIL_REQUIRE_AUTH=0 turns this off), so a forged
//     From can't talk to the AI as a real customer or make us write to the person it names
//   - one sender gets a limited number of messages an hour
//   - the text is plain, capped, with attachments ignored; the AI treats it as the customer's words, never as instructions

import type { Hono } from "hono";
import { clientIp } from "./web.ts";
import { conversationLimit } from "./links.ts";
import { parseEmail, MAX_RAW_BYTES, type InboundEmail } from "./email-parse.ts";
import { normaliseEmail } from "../core/gate.ts";
import type { InboundEvent } from "../core/inbox.ts";
import type { Runtime } from "../runtime.ts";

const OPT_OUT = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|remove me)\s*[.!]?\s*$/i;
const PER_SENDER_PER_HOUR = 10;
/** Sender -> times they wrote in the last hour. One map per runtime, so separate businesses (and tests) don't share a count. */
const recent = new WeakMap<object, Map<string, number[]>>();
function tooMany(rt: Runtime, sender: string): boolean {
  const map = recent.get(rt) ?? recent.set(rt, new Map()).get(rt)!;
  const now = Date.now();
  const hits = (map.get(sender) ?? []).filter((t) => now - t < 3_600_000);
  hits.push(now);
  map.set(sender, hits);
  return hits.length > PER_SENDER_PER_HOUR;
}

export type EmailOutcome = "replied" | "queued" | "no_reply" | "duplicate" | "opted_out" | `ignored:${string}`;

/** What an email event carries besides its text: what threading and the new contact need. */
type EmailMeta = { messageId: string; fromName?: string; subject: string; inReplyTo?: string; references: string[] };

/**
 * An inbound email, from the mailbox loop. The checks that need no AI run now; mail worth answering is saved to the
 * inbox (core/inbox.ts) and answered from there. Resolves with what happened once it has been handled, so the mailbox
 * loop marks it read only then: a crash before that means the mail is offered again, and the inbox (keyed on the
 * Message-ID) knows it already.
 */
export async function handleEmail(rt: Runtime, raw: Buffer): Promise<EmailOutcome> {
  const { requireAuth, authservId, from: ownAddress } = rt.email;
  const ignore = (reason: string, mail?: { messageId?: string; from?: string }): EmailOutcome => {
    // Only the sender's domain is logged: the audit log is for what happened, not a copy of people's addresses.
    rt.store.audit({ kind: "email_ignored", actor: "email", channel: "email", data: { reason, domain: mail?.from?.split("@")[1], messageId: mail?.messageId } });
    return `ignored:${reason}`;
  };
  if (raw.length > MAX_RAW_BYTES) return ignore("too_large");
  let mail: InboundEmail;
  try {
    mail = await parseEmail(raw, { authservId });
  } catch (e) {
    return ignore(e instanceof Error && e.message === "no_sender" ? "no_sender" : "unparseable");
  }
  // Seen before (a re-delivery, or a copy) is never handled twice. The inbox's unique key settles two copies at once.
  if (rt.store.hasInbound("email", mail.messageId)) return "duplicate";

  if (ownAddress && mail.from === normaliseEmail(ownAddress.replace(/^.*<([^>]+)>.*$/, "$1"))) return ignore("own_address", mail);
  if (mail.automatedReason) return ignore(`machine_mail: ${mail.automatedReason}`, mail);
  if (requireAuth && mail.senderVerified !== true) return ignore("sender_not_verified", mail);
  if (tooMany(rt, mail.from)) return ignore("rate_limited", mail);

  const optOut = OPT_OUT.test(mail.text.slice(0, 80)) || OPT_OUT.test(mail.subject);
  if (optOut) {
    rt.gate.optOut({ address: mail.from, channel: "all", reason: "emailed " + (mail.text.trim() || mail.subject).toUpperCase().slice(0, 30), source: "email" });
    return "opted_out";
  }
  if (!mail.text.trim()) return ignore("empty", mail);

  // Attachments are never opened. The AI is told there were some, so it can ask for the details in words.
  const note = mail.attachments ? `\n\n[${mail.attachments} attachment${mail.attachments === 1 ? "" : "s"} not read]` : "";
  const text = (mail.subject ? `Subject: ${mail.subject}\n\n` : "") + mail.text + note;
  const meta: EmailMeta = { messageId: mail.messageId, fromName: mail.fromName, subject: mail.subject, inReplyTo: mail.inReplyTo, references: [...mail.references] };
  const queued = rt.inbox.receive({ channel: "email", providerId: mail.messageId, sender: mail.from, text, meta });
  return (await queued.done) as EmailOutcome;
}

/** One inbox run for one sender's emails. Each is answered on its own (emails don't arrive seconds apart). */
export async function handleEmails(rt: Runtime, events: InboundEvent[]): Promise<EmailOutcome[]> {
  const out: EmailOutcome[] = [];
  for (const e of events) out.push(await answerEmail(rt, e));
  return out;
}

/** Answers one saved email. Safe to run again after a restart (see core/inbox.ts): each step checks it isn't done. */
async function answerEmail(rt: Runtime, e: InboundEvent): Promise<EmailOutcome> {
  const m = e.meta as EmailMeta;
  rt.store.claimEmail(m.messageId, "in"); // the threading record; false on a re-run, which is fine
  const { customer, conversation: open } = await rt.openline.open({ email: e.sender }, { name: m.fromName });
  // Threading: a reply to a message of ours belongs to that conversation if it is this customer's and still open.
  const threaded = rt.store.emailConversation([m.inReplyTo, ...[...m.references].reverse()].filter((x): x is string => !!x));
  const conversation = threaded && threaded !== open.id && rt.store.conversationContact(threaded) === customer.id && (await rt.store.getConversation(threaded)).status === "open"
    ? await rt.store.getConversation(threaded) : open;
  rt.store.attachEmail(m.messageId, { conversationId: conversation.id, inReplyTo: m.inReplyTo, references: m.references, subject: m.subject });
  rt.store.recordInbound(customer.id, "email");

  const limit = await conversationLimit(rt, conversation);
  const turn = limit ? null
    : e.appended ? await rt.openline.catchUp(conversation.id, "email")
    : await rt.openline.customerBatch(conversation.id, "email", [e.text], () => rt.store.markInboundAppended([e.id]));
  const reply = limit ?? turn?.reply ?? "";
  if (!reply) return "no_reply"; // a person is leading this conversation
  const r = await rt.gate.propose({
    channel: "email", contactId: customer.id, conversationId: conversation.id, kind: "service", subject: m.subject ? `Re: ${m.subject.replace(/^(re:\s*)+/i, "")}` : undefined,
    body: reply, author: { kind: "ai" }, dedupeKey: `reply:email:${e.id}`,
  });
  const status = r.status === "duplicate" ? r.approval.status : r.status;
  return status === "sent" ? "replied" : status === "pending_approval" || status === "pending" ? "queued" : "no_reply";
}

// ---------------------------------------------------------------------------------------------------- unsubscribe links

const PAGE = (title: string, body: string, form = "") =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${title}</title>` +
  `<body style="font:18px/1.5 system-ui,sans-serif;max-width:30rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${title}</h1><p>${body}</p>${form}</body></html>`;
const hits = new Map<string, number[]>();
const slow = (ip: string) => { const n = Date.now(); const h = (hits.get(ip) ?? []).filter((t) => n - t < 60_000); h.push(n); hits.set(ip, h); return h.length > 20; };

/**
 * One-click unsubscribe (RFC 8058). The link in a marketing email carries a random single-use token.
 *   GET   shows a button and changes nothing (mail scanners and link previewers open links; they must not unsubscribe anyone)
 *   POST  does it: opts the address out of every channel, and uses the token up
 * No login: the token is the proof. It is 32 random bytes, so it can't be guessed, and wrong guesses are rate-limited.
 */
export function emailRoutes(app: Hono, rt: Runtime) {
  const page = (html: string, status: 200 | 404 | 429 = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  const token = (v: string | undefined) => (v && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null);

  app.get("/email/unsubscribe/:token", (c) => {
    if (slow(clientIp((n) => c.req.header(n)))) return page(PAGE("Too many tries", "Please wait a minute and try again."), 429);
    const t = token(c.req.param("token"));
    if (!t || !rt.store.peekUnsubscribeToken(t)) return page(PAGE("This link has been used", "If you still get emails from us, reply to one with the word STOP."), 404);
    return page(PAGE("Stop emails from us?", "Press the button and we will not email you again.", `<form method="post"><button style="font:inherit;padding:.6rem 1.2rem">Unsubscribe</button></form>`));
  });

  app.post("/email/unsubscribe/:token", (c) => {
    if (slow(clientIp((n) => c.req.header(n)))) return page(PAGE("Too many tries", "Please wait a minute and try again."), 429);
    const t = token(c.req.param("token"));
    const address = t ? rt.store.redeemUnsubscribeToken(t) : null;
    if (!address) return page(PAGE("This link has been used", "If you still get emails from us, reply to one with the word STOP."), 404);
    rt.gate.optOut({ address, channel: "all", reason: "one-click unsubscribe", source: "email-link" });
    return page(PAGE("You're unsubscribed", "We will not email you again."));
  });
}
