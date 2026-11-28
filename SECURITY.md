# Security

## Report a problem privately

Use **Report a vulnerability** on the repository's Security tab (GitHub private vulnerability reporting). Please don't open a public issue or post it anywhere. If that isn't available, use the contact on [expanza.co.uk](https://expanza.co.uk).

Include what you did, what happened, and which version. I'll aim to reply within a few days and tell you what I'll do. This is a small, solo-run project: there is no bounty.

## What counts

OpenLine reads messages from strangers and can send messages in a business's name, so these matter most:

- A way to make it send without passing the send gate, or without the right approval or consent.
- Sending to someone on the suppression list, or past the caps.
- One contact's data reaching another contact, a customer's AI agent, or the browser.
- Getting into the staff workspace, the MCP connector or the agent endpoints without permission.
- Keys, tokens or sign-in codes leaking into logs, pages or the repository.
- Text from a stranger changing what the AI is allowed to do.

## What doesn't

- A model saying something odd. Answers can be wrong. The question is whether code stopped it doing harm; see the [threat model](docs/THREAT_MODEL.md).
- Problems that need an attacker to already hold your `.env`, your server or your Twilio account.
- Gmail-style sends made outside OpenLine's reach. That limit is documented in the [send gate decision](docs/adr/0001-send-gate.md).

## How it's designed

The [threat model](docs/THREAT_MODEL.md) lists what we defend and the code that does it. [SAFETY.md](SAFETY.md) explains the send rules in plain words.

Only the latest commit on `main` is supported.
