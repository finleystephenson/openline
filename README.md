# OpenLine

**Give your AI a phone, an inbox and a list of leads.**

Open-source AI that finds customers, writes to them and answers every call, text and email, 24/7.

It works inside the AI you already use (Claude, ChatGPT or Gemini). The connector gives it every channel, a memory of every conversation and a gate that keeps each send safe; playbooks teach it what to say, for sales, support, bookings and whatever else your business talks about. Your people stay in charge of what gets sent, and can step into any conversation.

Open source, MIT licence. Built by [Expanza](https://expanza.co.uk).

[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
<!-- Add the CI badge once the repository is public:
[![ci](https://github.com/finleystephenson/openline/actions/workflows/ci.yml/badge.svg)](https://github.com/finleystephenson/openline/actions/workflows/ci.yml) -->

![The staff workspace: an AI-drafted reply waiting for approval](docs/staff.png)

---

## Why it exists

Two things go wrong in customer conversations. Enquiries wait hours for a reply, and by then the customer has gone elsewhere: when Workato sent demo requests to 114 B2B firms in 2026, a personal email reply took nearly 12 hours on average and only one firm replied within five minutes ([Workato, March 2026](https://www.workato.com/the-connector/lead-response-time-study/)). Outreach goes wrong the other way: sent to the wrong people, saying nothing, and deleted unread.

OpenLine closes both gaps with one idea: **know who you're talking to, have a real reason to talk, and answer fast.**

## What's inside

OpenLine has three parts. The connector is the core. Playbooks and learning sit on top.

| Part | What it does | Needs |
|---|---|---|
| **Connector** | The core. Gives your AI what it can't do alone: phone calls, texts, WhatsApp, website chat, email, replies 24/7, a memory of every contact and conversation, a send gate, an approval queue, staff takeover, and answers for your customers' AI agents. | Node 24, your own Anthropic key, and Twilio or WhatsApp if you want those channels. |
| **Playbooks** | Starter skills for the conversations a business has: prospecting, research, outreach and follow-up (sales; real Companies House signals, sourced briefs and checked claims, see [prospecting](docs/prospecting.md)), enquiries, support, bookings. Each draft comes with the reason and sources. [Write your own](docs/write-a-playbook.md) for hiring, collections, supplier chasing, renewals. | Claude, ChatGPT/Codex or Gemini. Nothing to host. |
| **Learning** | Every edit, rejection and reply teaches it. Lessons are saved to a private `playbook.md` on your machine and read before every draft. | Nothing. It's local. |

## Start in two minutes (playbooks only)

In Claude Code:

```
/plugin marketplace add finleystephenson/openline
/plugin install openline@openline
```

Then connect your email and calendar under Connectors and say **"Set up OpenLine."** It asks what you sell, who to, and what you want, then gets to work.

ChatGPT, Codex, Gemini and Claude chat: see [docs/skills.md](docs/skills.md).

## What you can ask it

- "Find firms within 20 miles of Leeds that took out asset finance two to four years ago, and tell me why each one is worth a conversation."
- "Research the top ten and draft a first email to each."
- "Follow up with everyone who enquired last week and didn't book."
- "Answer anyone who messages us tonight, book them in, and text me if someone needs a person."
- "A customer says their order arrived broken. Check our returns policy, reply kindly and pass it to me if it needs a refund."

Worked set-ups for different businesses are in [recipes/](recipes/):
- [a solo owner finding local clients](recipes/solo-owner-local-clients.md)
- [a van dealership finding fleet buyers](recipes/van-dealership-fleet-buyers.md)
- [an agency building on OpenLine](recipes/agency-on-openline.md)
- [a data team enriching leads](recipes/data-team-enrichment.md)
- [replying to every enquiry in five minutes](recipes/five-minute-replies.md)
- [support and bookings, all hours](recipes/support-and-bookings.md)

## Ready for your customers' AI

More and more customers will send their own AI assistant to ask questions, compare and book. OpenLine answers those assistants properly:
- **Answers come only from your own facts,** each with its source. If it doesn't know, it says "unknown". No model writes these answers, so a cleverly worded request can't change them.
- **Bookings and quotes need the real person.** An assistant can ask, but the person it acts for has to confirm before anything reaches your diary.
- **Assistants must say who they are and who they act for.** Each one is rate-limited, so nobody can scrape your prices or flood your bookings.
- **Easy to find.** OpenLine publishes a machine-readable profile (`/llms.txt` and schema.org data) that you can also add to your own website, so assistants can find you and describe you accurately.

More in [docs/agents.md](docs/agents.md).

## Safe by design

OpenLine reads messages from strangers and can send messages in your name, so it's built to stay safe **even if the AI is completely fooled**.

- **One gate for every send.** Every email, text, call or WhatsApp message OpenLine sends passes the same checks in plain code. The AI can't skip them:
  - opt-outs and your suppression list
  - company or individual
  - consent records
  - TPS and CTPS for marketing calls. **No TPS/CTPS lookup ships.** Until you plug in a screening source (the `tps` option on `SendGate`, see [SAFETY.md](SAFETY.md#3-uk-rules)), every marketing call without specific consent is blocked
  - an opt-out line where the law needs one
  - rate and spend caps
- **You approve the exact message.** Approval is tied to a fingerprint of the precise text and recipient, and can be used only once. You can let it send on its own for the channels you choose.
- **A log that can't be rewritten.** Every decision goes into an append-only audit log, where each entry seals the one before.
- **Knows the rules.** It knows the UK rules for email, text and phone marketing (PECR and UK GDPR) and warns you before a message would break them.

**Email your AI sends through its own connector (Gmail, for example) is not gated.** OpenLine can check the text first (`openline_check_send`) and log it afterwards (`openline_record_external_send`), but only if the AI asks, and it can't block the send. For gated email, send through OpenLine's own email channel (SMTP, [docs/email.md](docs/email.md)) and keep the Gmail connector on draft-only. The [send gate decision](docs/adr/0001-send-gate.md) explains where that line is. Website chat replies and the words spoken on a live call are also not gated message by message: the person is already in the conversation, so they get the core's checks instead (the AI says it's an AI and can't claim to be a person). Read the [threat model](docs/THREAT_MODEL.md) too.

**WhatsApp ships switched off.** Meta's WhatsApp Business terms, since 15 January 2026, bar general-purpose AI assistants from the Business API; assistants for one business's customer service appear allowed. Read Meta's current terms before you switch it on ([docs/whatsapp.md](docs/whatsapp.md)).

## Run the connector yourself

```
git clone https://github.com/finleystephenson/openline
cd openline
pnpm install
cp .env.example .env        # add your Anthropic key; Twilio and WhatsApp are optional
pnpm start                  # website chat, text and phone on http://localhost:8787, and the staff workspace at /staff
pnpm mcp                    # the connector for your AI assistant, over stdio
```

It starts with an example business, Harbour Garage. Open http://localhost:8787/staff to work alongside the AI: approve drafts, take over any conversation and hand it back ([docs/staff.md](docs/staff.md)). Make it yours with [docs/set-up-your-business.md](docs/set-up-your-business.md). Phone and text: [docs/twilio.md](docs/twilio.md). WhatsApp: [docs/whatsapp.md](docs/whatsapp.md).

What your AI assistant may do is set by scopes (`OPENLINE_MCP_SCOPES`): `read` and `propose` by default. The `send` scope only lets messages go out on their own where you set approval to "off". No scope lets the assistant approve a message: it asks you (`openline_request_approval` texts you the exact message) and you reply `YES <code>` or approve in the staff workspace.

## Check it

```
pnpm check       # types
pnpm test        # unit, property and contract tests, including the send gate
pnpm eval --dry  # one conversation end to end with a stand-in model
```

## Status and limits

OpenLine is early: no tagged release yet, and one example business. The tests pass, but the evals are small and the AI can still be wrong, so keep a person approving what goes out. What is and isn't checked, with today's numbers: [docs/evaluation.md](docs/evaluation.md). What it will and won't do: [SCOPE.md](SCOPE.md). How sending stays safe and legal: [SAFETY.md](SAFETY.md).

## Learn more

- [How it works](docs/how-it-works.md)
- [Playbooks and installing them](docs/skills.md)
- [Write your own playbook](docs/write-a-playbook.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md) and [changelog](CHANGELOG.md)

OpenLine is one of Expanza's open-source projects. If you'd like it built into your business, [we can help](https://expanza.co.uk).
