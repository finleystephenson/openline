# 0001. Every outbound message passes one gate

Status: accepted

## Context

OpenLine lets an AI model write to real people by email, text, phone and WhatsApp. The model reads text from strangers, so it can be tricked. UK rules (PECR, UK GDPR) put the legal responsibility on whoever sends, and fines are large. A rule that lives only in a prompt ("do not message people who opted out") is a request, not a control.

## Decision

All outbound messages go through one function in plain code: `SendGate` in `src/core/gate.ts`. There is no other path to a transport (Twilio, email, WhatsApp). The transports are held privately inside the gate, so code elsewhere cannot call them.

The model (or any MCP client) can only **propose** a structured message. The gate answers `allow`, `needs_approval` or `block`, and writes every answer to the audit log.

The gate checks, in this order:

1. **Kill switch.** If the owner has paused sending, block.
2. **Channel permission.** Is this channel switched on for the business?
3. **Recipient binding.** A reply must go to the contact that conversation belongs to. Outreach must go to a stored contact.
4. **Recipient type.** Company or individual. Unknown counts as individual.
5. **Suppression list.** One list across channels. Block if the address (or the contact) is on it.
6. **Message class.** Code decides service or marketing: it is service only if the contact wrote to us recently. The model's own label is ignored.
7. **TPS/CTPS for calls.** A pluggable check. Registered or unknown blocks a marketing call unless there is specific call consent.
8. **Consent or lawful basis record.** Marketing to an individual needs consent for that channel (soft opt-in for email and SMS if the record says so). Marketing to a company needs any recorded basis. Automated or AI-voiced calls need consent that covers automated calls.
9. **Opt-out line and sender identity.** Marketing messages must carry them. Code appends the opt-out line before approval, so the approver sees the final text.
10. **Rate and spend caps.** Per contact, per channel and per business per day, plus a daily spend cap. Counted from the audit log.
11. **Human approval of the exact payload**, unless the business has turned approval off for that action class (`reply`, `outreach`, `call`). Approval is bound to a hash of channel, recipient and text, is single-use, and is claimed atomically. A message written by a human member of staff counts as approved by them.

Checks 1 to 10 are **never** skipped, even when approval is off. They run again at the moment of sending, because things change between proposal and approval (someone may have opted out meanwhile).

The audit log is append-only. The database rejects updates and deletes, and each row includes the hash of the previous row.

## What the gate does not cover

- Replies inside a live session the customer started (web chat, or speech during a call they are on). The customer is connected and nothing is pushed to them.
- Notices to the business's own configured staff numbers. These go through `gate.notifyStaff`, which can only reach numbers set in configuration and is also audited.
- Email sent by the user's own email tool (for example an assistant's Gmail connector). See "External sends" below.

## External sends

Email usually goes out through the user's own assistant connector (Gmail, Outlook). OpenLine does not hold that transport, so the gate **cannot physically stop** such a send. Two MCP tools narrow the gap:

- `openline_check_send` (read scope): the assistant submits the channel, contact and text before sending. The gate returns allowed or blocked, the reasons, and the exact text to send (opt-out line appended). Nothing is sent or queued.
- `openline_record_external_send` (propose scope): after sending, the assistant reports the exact text. OpenLine re-runs the rules on it, writes an `external_send` row to the audit log, counts it toward the daily caps, adds it to the contact's conversation, and moves the lead to "contacted". A message that broke the rules is still recorded, flagged non-compliant with the reasons, and does not advance follow-up.

What is enforced: the gate's verdict is computed in code from facts (suppression, consent, caps), not from the assistant's claims; the verdict and every reported send are in the append-only audit log; reported sends count toward caps; a mismatch between checked and sent text is noted.

What is only advised: that the assistant calls `check_send` first, obeys a "blocked" answer, sends exactly the returned text, and reports the send afterwards. A fooled or careless assistant can skip all three, and a send it never reports is invisible to OpenLine. The audit log therefore shows what was reported, not everything that happened. Treat Gmail-style sends as honour-system with a paper trail, and keep the email connector's own send permission off, or set to draft-only, for assistants that read untrusted text.

Closing the gap fully needs an email transport OpenLine controls (SMTP or an email API) behind the gate.

## Consequences

- Safe defaults: approval is required for everything unless the owner changes it.
- The rules are testable. Property-style tests generate many random requests and assert that no transport call happens without an allowing decision and a matching audit row.
- A business that turns approval off for a class still gets every blocking check.
- Cost: some legitimate messages are blocked (unknown recipient type, no consent record). That is intended. The block reason is returned so a person can fix the record.
- The TPS/CTPS lookup and the legal truth of consent records are the user's responsibility.

## Alternatives rejected

- **Prompt rules only.** A fooled model ignores them.
- **Checks inside each channel.** Easy to forget one; the gate makes forgetting impossible because there is only one way to send.
- **Approval of a message ID rather than its content.** The text could change after approval.
