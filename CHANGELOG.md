# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). OpenLine hasn't had a tagged release yet.

## Unreleased

Changed (breaking for MCP users):

- **The `openline_approve` MCP tool is gone.** An assistant could approve its own drafts with the `send` scope, and the log then named the operator as the approver. Now no scope can approve. The new `openline_request_approval` (propose scope) texts the business's staff number the exact message and a six-character code; replying `YES <code>` approves it as the owner, `NO <code> <reason>` rejects it. The staff workspace works as before. The `send` scope now only lets proposals go out where the business set approval to "off".
- MCP reject, hand-over and hand-back are logged as `mcp (for staff:<operator>)`, not as the operator.

Docs corrected:

- Workato figures now match the source (personal email nearly 12 hours on average; one firm in five minutes), in the README and the enquiries skill.
- Said plainly: email sent through the AI's own Gmail connector is not gated (check first, log after, only if the AI asks); website chat replies and words on a live call aren't gated one by one; no TPS/CTPS lookup ships (marketing calls stay blocked until you plug one in); WhatsApp ships off, with Meta's 15 January 2026 terms.

Added:

- **A durable inbox for texts and emails** (`src/core/inbox.ts`, table `inbound_events`): saved before anything acts on them, de-duplicated on the provider's id (Twilio retries), one worker per sender, quick texts batched into one reply (`OPENLINE_BATCH_MS`, default 3000), half-done messages re-run on start-up, failures retried then marked failed. See [docs/how-it-works.md](docs/how-it-works.md#texts-and-emails-the-inbox-and-the-outbox).
- `dedupeKey` on `SendGate.propose`: a second proposal with the same key returns the first (`status: "duplicate"`) and sends nothing.
- **Eval repeats and judge checks.** `pnpm eval --runs N` reports pass@1 and pass^N with 95% Wilson intervals (counted over cases) and lists flaky cases. `pnpm eval:agreement` makes a blind label sheet from a results file and reports judge-versus-person agreement and Cohen's kappa. A sheet for the published run is in `evals/labels/`, unlabelled.
- **Outbox recovery.** The `approvals` table is the outbox, and sends are at most once. A transport call that takes over 60 seconds, or a row a stopped process left in `sending` (swept at start-up and every minute by `SendGate.recoverStuckSends`), becomes `failed` with `uncertain: true` and a reason, and staff get a text. Nothing is re-sent automatically. A provider's late answer still records the true result.

What exists today:

- Eight skills (set-up, prospect, research, write, follow-up, enquiries, learn, the UK rules) for Claude, ChatGPT/Codex and Gemini.
- A connector server: website chat, text and phone through Twilio, WhatsApp, and an MCP server for your own assistant.
- One send gate for every outbound message, with approval tied to the exact text, suppression list, consent records, caps and an append-only audit log.
- A staff workspace at `/staff`: approve, edit or reject drafts, take over any conversation and hand it back, with code sign-in.
- An endpoint for customers' AI assistants, answering from your stored facts, with confirmation by the person.
- A published profile (`/llms.txt` and schema.org data).
- Tests (`pnpm test`) and a conversation eval (`pnpm eval`). See [docs/evaluation.md](docs/evaluation.md).
- An example business, Harbour Garage.
- Email through the gate: read a mailbox over IMAP, reply over SMTP with threading headers, ignore auto-replies and unverified senders ([docs/email.md](docs/email.md)).
- A gate API for n8n, Make and scripts: `POST /gate/v1/check` and `/gate/v1/record`, with per-integration keys ([docs/gate-api.md](docs/gate-api.md)).
