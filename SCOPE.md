# Scope

## What OpenLine is

Open-source software that helps a small business find customers, write to them properly and answer every enquiry fast, through the AI assistant they already use (Claude, ChatGPT or Gemini). Three parts:

- **Skills:** plain text files that teach your assistant to prospect, research, write, follow up and answer.
- **Connector:** a small server that adds phone, text, WhatsApp, website chat, a memory of every contact, an approval queue and a staff workspace.
- **Learning:** edits and replies are saved to a private `playbook.md` on your machine.

One thing is fixed: every message that leaves goes through one send gate, in code.

## What it isn't

- **Not a bulk sender.** No mass mailing, no scraped lists, no buying leads. Daily caps are built in.
- **Not a way around the law.** It blocks sends the UK rules forbid. It is guidance, not legal advice.
- **Not a CRM.** It remembers contacts so it can talk to them. It won't grow into a full sales suite.
- **Not hosted.** You run it with your own keys. We never see your data.
- **Not for one business only.** Business-specific facts live in `business/<name>/facts.md`, not in the code.
- **Not autonomous by default.** A person approves messages until you choose otherwise, per channel.
- **Not a full email client.** Email goes out through your assistant's own connector; OpenLine checks it first and records it after. See [SAFETY.md](SAFETY.md).
- **Not outside the UK rulebook yet.** The checks are for UK PECR and UK GDPR. Other countries need their own.

## Saying no

Ideas that don't fit are fine to decline. If you want something that doesn't fit, a fork is welcome.
