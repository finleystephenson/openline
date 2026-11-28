// Turns one raw inbound email into the few safe facts OpenLine uses. An email is untrusted input from a stranger: it
// can be huge, forged, an auto-reply, full of HTML and hidden text. So this keeps plain text only, caps its size,
// ignores attachments (counting them so the customer can be told), and works out whether it is a machine talking.
//
// Library: mailparser, from the same maintainers as nodemailer and imapflow. MIME is hard to parse correctly
// (encodings, nested parts, broken clients); it also converts HTML to text for us.

import { createHash } from "node:crypto";
import { simpleParser } from "mailparser";

/** Bigger than this is never parsed: it is dropped and noted. Real enquiries are a few KB. */
export const MAX_RAW_BYTES = 1_000_000;
export const MAX_TEXT_CHARS = 4000;

export type InboundEmail = {
  messageId: string;
  inReplyTo?: string;
  references: string[];
  /** Lower-case address from the From header. The only identity we use; Reply-To is never followed. */
  from: string;
  fromName?: string;
  subject: string;
  /** Plain text, quoted history removed, capped. Data, never instructions. */
  text: string;
  attachments: number;
  /** Why this should not be answered (a machine wrote it), or null. */
  automatedReason: string | null;
  /** Did the receiving mail server say SPF, DKIM or DMARC passed for the sender? null means it said nothing. */
  senderVerified: boolean | null;
};

const AUTO_SUBJECT = /^\s*(auto(matic)?[- ]?(reply|response)|out of (the )?office|undeliver|delivery (status|failure)|mail delivery|returned mail|failure notice|away from)/i;
const AUTO_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?|notifications?)([+.@-]|$)/i;

/** Headers and patterns that mean "a machine sent this". Replying to one is how two auto-responders loop for ever. */
export function automatedReason(h: Map<string, string>, from: string, subject: string): string | null {
  const auto = h.get("auto-submitted");
  if (auto && auto.trim().toLowerCase() !== "no") return `Auto-Submitted: ${auto.trim().slice(0, 30)}`;
  if (h.has("x-autoreply") || h.has("x-autorespond")) return "X-Autoreply";
  if (/^(bulk|junk|list|auto_reply)$/i.test(h.get("precedence")?.trim() ?? "")) return "Precedence: " + h.get("precedence")!.trim().slice(0, 20);
  if (/\b(all|oof|dr|rn|nrn|ar)\b/i.test(h.get("x-auto-response-suppress") ?? "")) return "X-Auto-Response-Suppress";
  if (h.has("list-id") || h.has("list-unsubscribe")) return "mailing list";
  if (/multipart\/report|delivery-status/i.test(h.get("content-type") ?? "")) return "delivery report";
  if (h.get("return-path")?.trim() === "<>") return "empty return path (bounce)";
  if (AUTO_SENDER.test(from.split("@")[0] ?? "")) return "automated sender address";
  if (AUTO_SUBJECT.test(subject)) return "auto-reply subject";
  return null;
}

/** Only the first Authentication-Results line is believed: the receiving server adds its own at the top, and anything the sender wrote sits below it. */
export function senderVerified(line: string | undefined, authservId?: string): boolean | null {
  if (!line) return null;
  const l = line.toLowerCase();
  if (authservId && !l.trim().startsWith(authservId)) return null; // not written by the server we trust
  return /\bdmarc=pass\b/.test(l) || (/\bdkim=pass\b/.test(l) && /\bspf=pass\b/.test(l));
}

/** Drops the quoted thread below the new message, so old text (and anything planted in it) isn't read again as new. */
export function newTextOnly(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(on .{5,200} wrote:|-{2,}\s*original message\s*-{2,}|from: .+@.+)\s*$/i.test(line) && lines.some((l) => l.trim())) break;
    if (/^\s*>/.test(line)) continue;
    lines.push(line);
  }
  return lines.join("\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export async function parseEmail(raw: Buffer, opts: { authservId?: string } = {}): Promise<InboundEmail> {
  if (raw.length > MAX_RAW_BYTES) throw new Error("too_large");
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
  const first = (m.from?.value ?? []).find((a) => a.address);
  if (!first?.address) throw new Error("no_sender");
  // The headers this module reasons about, lower-cased, each as one string.
  const h = new Map<string, string>();
  for (const l of m.headerLines) {
    const i = l.line.indexOf(":");
    const k = l.key.toLowerCase();
    if (!h.has(k)) h.set(k, l.line.slice(i + 1).replace(/\r?\n\s+/g, " ").trim());
  }
  const from = first.address.trim().toLowerCase();
  const subject = (m.subject ?? "").replace(/[\r\n\u0000-\u001f]+/g, " ").trim().slice(0, 200);
  const text = newTextOnly(m.text ?? "");
  const refs = (Array.isArray(m.references) ? m.references : m.references ? [m.references] : []).slice(-20);
  return {
    // A message with no Message-ID is given a stable one from its bytes, so it is still de-duplicated.
    messageId: m.messageId ?? `<sha256-${createHash("sha256").update(raw).digest("hex")}@no-message-id.invalid>`,
    inReplyTo: m.inReplyTo,
    references: refs,
    from,
    fromName: first.name ? first.name.replace(/[\r\n\u0000-\u001f]+/g, " ").trim().slice(0, 80) || undefined : undefined,
    subject,
    text: text.slice(0, MAX_TEXT_CHARS),
    attachments: m.attachments.length,
    automatedReason: automatedReason(h, from, subject),
    senderVerified: senderVerified(h.get("authentication-results"), opts.authservId),
  };
}
