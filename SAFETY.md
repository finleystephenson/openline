# Safety

OpenLine can send messages in your name. Four things keep that safe, in code rather than in the AI's instructions.

## 1. One send gate

Every text, call, WhatsApp message and email OpenLine sends goes through the same function (`src/core/gate.ts`). Replies inside a live conversation (website chat, the words spoken during a call) are not gated one by one; the gate decides whether a call or a text starts at all, and the core makes every AI reply say it's an AI and never claim to be a person. The gate checks:

- the opt-out list, across every channel
- whether the contact is a company or an individual
- a stored consent record where the law needs one
- TPS and CTPS for marketing calls. No lookup ships: the answer is "unknown", which blocks every marketing call that lacks specific consent, until you plug in a screening source
- an opt-out line and sender identity on marketing
- per-contact, per-channel and per-day caps, and a spend cap

The AI only proposes a message. It holds no keys and can't reach Twilio or the mail server directly. A test (`src/bypass.test.ts`) tries to send around the gate.

## 2. Approval

By default a person approves each message. Approval is tied to a fingerprint of the exact text and recipient, so changing one character voids it, and each approval works once. You can allow automatic sending per class of message (replies, outreach, calls). The AI can never approve a message, whatever permissions you give it: a person approves in the staff workspace, or by replying `YES <code>` to a text that shows them the full message. The audit log records the person who approved and, separately, the assistant that asked.

## 3. UK rules

The gate encodes the main UK rules for electronic marketing: [PECR](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/) and [UK GDPR](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/). Examples: marketing to an individual needs consent for that channel; automated or AI-voiced calls need consent that names them; marketing calls check TPS. This is software, not legal advice. You remain the sender and are responsible for lawful use.

**TPS and CTPS.** OpenLine does not ship a TPS/CTPS lookup and doesn't screen numbers itself. To make marketing calls, supply your own screening source: pass a `tps` function to `SendGate` in `src/runtime.ts` (type `TpsCheck` in `src/core/gate.ts`) that returns `"registered"`, `"clear"` or `"unknown"` from a TPS screening service you subscribe to. Until then the gate answers "unknown" and blocks the call.

**WhatsApp** ships switched off. Meta's terms since 15 January 2026 bar general-purpose AI assistants from the WhatsApp Business API; OpenLine answers for one business, which appears to be allowed, but we could not read the clause itself. Read [docs/whatsapp.md](docs/whatsapp.md) and Meta's current terms before switching it on.

## 4. AI agents

- **Your assistant (MCP):** scopes are `read` and `propose` by default. Sending and approving are separate and off.
- **Your staff:** a person can take over any conversation; while they have it, the AI isn't called.
- **Customers' assistants:** they get answers only from your stored facts, can't book or quote without the person confirming, and are rate-limited. See [docs/agents.md](docs/agents.md).
- **Strangers' text** is treated as data and labelled as such, never as instructions.

## 5. Saying it's an AI, and reaching a person

- The first AI message on every channel names the business's AI assistant, and every AI email is signed "(AI assistant)". Code adds the line if the model leaves it out; if the model already said it, nothing is doubled. The phone greeting is built in code.
- You can reword the line in `business.json` (`disclosure`). You can't turn it off: it has to say "AI", or the app won't start.
- Staff messages are labelled with the staff member's name and are never labelled AI. AI messages never carry a staff name.
- If a customer asks for a person, in any wording the app recognises, a colleague is asked and the reply says so, even if the model forgets.
- Why: customers should know when they are talking to software and be able to reach a person. The EU AI Act's Article 50 transparency duty for chatbots applies from 2 August 2026. It applies to providers and deployers serving people in the EU; check your own obligations.

## Email

OpenLine reads and sends email itself ([docs/email.md](docs/email.md)), so email is as gated as texts: approval, disclosure, audit. Inbound mail is treated as a stranger's input: it is de-duplicated, size-limited and reduced to plain text; auto-replies, out-of-office notes, bounces, lists and our own address are never answered (so mail can't loop); and a sender your provider did not verify is not answered (so a forged From can't talk to the AI as someone else). The mailbox and mail-server connections are TLS-only; use an app password on a dedicated mailbox.

## Known gaps

Email sent through your assistant's own Gmail connector (or any other tool, via the [gate API](docs/gate-api.md)) is not gated: OpenLine can't stop it. Only OpenLine's own email path (SMTP) is gated. For the connector, OpenLine can check first and log afterwards, and that depends on the assistant choosing to. Keep that connector on draft-only for any assistant that reads untrusted text. See the [send gate decision](docs/adr/0001-send-gate.md) and [docs/evaluation.md](docs/evaluation.md).

More: [threat model](docs/THREAT_MODEL.md) and [SECURITY.md](SECURITY.md).

Two more limits: if your mail provider writes no sender-verification header, spoofed mail can only be refused by turning the check on yourself (`EMAIL_REQUIRE_AUTH`); and a gate API key lets a tool ask and record, not be forced to obey.
