// Sending email, as a transport for the send gate. Like Twilio, only runtime.ts hands this to the gate (a test checks).
//
// Library: nodemailer, the standard Node SMTP client. It handles TLS, header encoding and header-injection safely;
// writing SMTP by hand would be the risky choice. TLS is not optional: port 465 is TLS from the first byte, any other
// port must upgrade with STARTTLS or the send fails (requireTLS), and certificates are always verified.
//
// What this adds on top: a Message-ID we choose (so inbound replies can be matched to it), In-Reply-To and References so
// the message lands in the customer's existing thread, Auto-Submitted on anything software wrote (RFC 3834, so other
// auto-responders don't answer it), and List-Unsubscribe on marketing.

import { randomUUID } from "node:crypto";
import { createTransport, type Transporter } from "nodemailer";
import type { Transport } from "../core/gate.ts";

/** `publicUrl` (the https address of this server) switches on the one-click unsubscribe link; without it marketing carries mailto only. */
export type SmtpSettings = { host: string; port: number; user: string; password: string; from: string; publicUrl?: string };

/** What the transport needs from the store: how to thread, and somewhere to note the Message-ID it sent. */
export interface MailLog {
  emailThread(conversationId: string): { parentId: string; references: string[]; subject?: string } | null;
  /** A fresh single-use token for the one-click unsubscribe link. */
  createUnsubscribeToken(address: string): string;
  claimEmail(messageId: string, direction: "in" | "out"): boolean;
  attachEmail(messageId: string, e: { conversationId: string; inReplyTo?: string; references: string[]; subject?: string }): void;
}

export const smtpTransporter = (s: SmtpSettings): Transporter =>
  createTransport({
    host: s.host, port: s.port, secure: s.port === 465, requireTLS: true,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user: s.user, pass: s.password },
    // A stuck server must not hold a send open for ever.
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });

const oneLine = (s: string) => s.replace(/[\r\n\u0000-\u001f]+/g, " ").trim();
const addressOf = (from: string) => from.match(/<([^>]+)>/)?.[1] ?? from;

export function emailTransport(s: SmtpSettings, log: MailLog, mailer: Pick<Transporter, "sendMail"> = smtpTransporter(s)): Transport {
  const domain = addressOf(s.from).split("@")[1] ?? "localhost";
  return async ({ to, body, subject, conversationId, kind, automated }) => {
    const thread = conversationId ? log.emailThread(conversationId) : null;
    const base = oneLine(subject ?? thread?.subject ?? "Your message");
    const messageId = `<${randomUUID()}@${domain}>`;
    const headers: Record<string, string> = {};
    if (automated) headers["Auto-Submitted"] = "auto-replied";
    if (kind === "marketing") {
      // The https link is RFC 8058 one-click (what Gmail and Yahoo expect from bulk senders): a mail app POSTs to it and
      // the opt-out happens with no login. The mailto stays as the fallback; inbound mail asking to unsubscribe is an opt-out too.
      const mailto = `<mailto:${addressOf(s.from)}?subject=unsubscribe>`;
      if (s.publicUrl?.startsWith("https://")) {
        headers["List-Unsubscribe"] = `<${s.publicUrl.replace(/\/+$/, "")}/email/unsubscribe/${log.createUnsubscribeToken(to)}>, ${mailto}`;
        headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
      } else headers["List-Unsubscribe"] = mailto;
    }
    try {
      await mailer.sendMail({
        from: s.from, to, subject: /^re:/i.test(base) || !thread ? base : `Re: ${base}`, text: body, messageId,
        inReplyTo: thread?.parentId, references: thread?.references, headers,
      });
    } catch (e) {
      return { ok: false, error: `The mail server refused the email (${oneLine(String(e)).slice(0, 120)})` };
    }
    if (log.claimEmail(messageId, "out") && conversationId) {
      log.attachEmail(messageId, { conversationId, inReplyTo: thread?.parentId, references: thread?.references ?? [], subject: base });
    }
    return { ok: true, id: messageId };
  };
}
