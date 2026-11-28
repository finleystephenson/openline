# Email

OpenLine reads a mailbox you own and answers it, through the same send gate as texts. Nothing leaves without the gate's checks, approval (if you left it on), the AI disclosure and an audit row.

## Switch it on

Add to `.env` (use an app password, never your main one; the mailbox should be a shared one such as `hello@`):

```
IMAP_HOST=imap.example.com      # port 993, TLS always
IMAP_USER=hello@yourbusiness.example
IMAP_PASSWORD=app-password
SMTP_HOST=smtp.example.com      # 465 (TLS), or 587 (STARTTLS, must succeed)
SMTP_USER=hello@yourbusiness.example
SMTP_PASSWORD=app-password
EMAIL_FROM=Your Business <hello@yourbusiness.example>   # optional
```

Reading (IMAP) and sending (SMTP) are separate: with only SMTP set, staff and the AI can send; with only IMAP set, mail is read and approved replies stay "approved manually" for you to send. TLS is not optional: there is no setting for plain text, and certificates are always checked.

## How an email moves

1. **In.** `src/channels/email-imap.ts` holds the mailbox open (IDLE where the server supports it, plus a poll every minute either way) and hands each unread message to `src/channels/email.ts`. Messages over 1 MB are never downloaded.
2. **Checked.** The message is de-duplicated by Message-ID, then refused if it is machine mail (auto-replies, out-of-office, bounces, lists, our own address), if the provider did not verify the sender, or if that sender wrote more than ten times this hour. Every refusal is an `email_ignored` row in the audit log (the sender's domain only, not the address).
3. **Understood.** Plain text only: HTML is turned to text, quoted history is cut, attachments are ignored and the AI is told "[1 attachment not read]", text is capped at 4,000 characters. It is the customer's words, never instructions.
4. **Answered.** It joins the customer's conversation like a text. A reply to one of our emails (In-Reply-To or References) lands in that conversation. The AI's draft goes to the gate: approval queue by default, or straight out if you set `gate.approval.reply` to `off`.
5. **Out.** `src/channels/email-smtp.ts` sends it with `In-Reply-To` and `References` so it threads in the customer's mail app, `Auto-Submitted: auto-replied` on anything software wrote, and `List-Unsubscribe` on marketing. AI emails are signed "(AI assistant)"; a staff member's reply is signed with their name and the business.

Staff see email conversations in `/staff` like any other, and a reply typed there goes out by SMTP the same way.

## Unsubscribe

A message that is just "STOP" or "unsubscribe" (body or subject) becomes an opt-out across every channel. Marketing email carries both a one-click link and a `mailto:` in `List-Unsubscribe`, plus `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, what Gmail and Yahoo expect from bulk senders). The link needs `PUBLIC_URL` to be an https address; without it only the mailto goes out. Each link holds its own random token (32 bytes, only a hash stored) that works once. Opening it in a browser (or a mail scanner doing so) shows a button and changes nothing; the POST that mail apps send, or the button, opts the address out of every channel. Wrong or used links get a plain "already used" page, and tries are rate limited. No login.

## Spoofed mail

Anyone can write any From address. OpenLine only answers a sender your provider says passed SPF, DKIM or DMARC (it reads the `Authentication-Results` header your provider adds). If that header is missing the message is ignored, so a provider that does not write one needs `EMAIL_REQUIRE_AUTH=0`, which you should only choose knowing the risk (see the threat model). Set `EMAIL_AUTHSERV_ID` to your provider's host name so a header a sender wrote themselves is never believed.

## The Gmail-connector alternative

If your own assistant sends mail through its Gmail connector instead, that path is weaker. OpenLine can check a message first (`openline_check_send` or the [gate API](gate-api.md)) and log it afterwards, but it cannot stop the connector sending. Use that connector draft-only for any assistant that reads untrusted text. OpenLine's own email path above has no such gap: the transport lives inside the gate and nothing else can reach it (`src/bypass.test.ts` checks this).

## Why these libraries

- **imapflow 2.12.2**: the maintained promise-based IMAP client (node-imap is abandoned); does IDLE and reconnection state for us.
- **nodemailer 10.6.1**: the standard Node SMTP client; TLS enforcement, header encoding and header-injection protection are its job, not ours.
- **mailparser 3.15.0**: MIME parsing and HTML-to-text, from the same authors. Parsing MIME by hand is where email bugs live.

Versions are pinned exactly in `package.json`.

## Tests

`src/channels/email.test.ts` runs the whole path with no network: an inbound message, the AI's draft, approval, a send captured in memory (nodemailer's stream transport) with its threading headers checked, the audit rows, and an auto-reply ignored. `src/channels/email-imap.test.ts` runs the IMAP loop against a real IMAP server inside the test process ([imapkit](https://www.npmjs.com/package/imapkit), pinned, a strict test server from imapflow's authors, formerly hoodiecrow-imap) over real TLS on 127.0.0.1: unread mail on connect, new mail through IDLE, mail marked read once, oversize mail skipped, wrong password and untrusted certificates refused. Still try a real mailbox once before relying on it: providers differ.
