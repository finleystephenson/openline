# Check before you send, in n8n or Make

Why: an automation that emails or texts people can break opt-outs and consent without anyone noticing. Two HTTP calls put OpenLine's rules in front of it. Read [docs/gate-api.md](../docs/gate-api.md) first; it cannot stop a send, so the "only continue if allowed" step below is what makes it work.

## You need
- OpenLine running somewhere your tool can reach over https.
- A key: `pnpm staff gate-key add "n8n"` (or "make"). Store it as a credential, not in the workflow.

## n8n

1. **HTTP Request** node, named `Gate check`. Method POST, URL `https://YOUR-HOST/gate/v1/check`. Authentication: Generic credential, Header Auth, name `Authorization`, value `Bearer olg_...`. Body (JSON): `{"channel":"email","to":"{{ $json.email }}","kind":"service","subject":"{{ $json.subject }}","body":"{{ $json.message }}"}`.
2. **Switch** node on `{{ $json.verdict }}` with three outputs. `allowed` goes to the send (step 3). `needs_approval` goes to a note to yourself ("waiting for a person: {{ $json.howToApprove }}"); OpenLine sends it after a person approves, so nothing is sent from n8n. `blocked` goes to a node that shows `{{ $json.reasons }}`. Never wire the last two to the send.
3. **Send** node (Gmail, SMTP, Twilio...) on the `allowed` output. Body: `{{ $('Gate check').item.json.text }}` (the gate's text, not your original). Recipient: `{{ $('Gate check').item.json.to }}`.
4. **HTTP Request** node, `Gate record`, after the send, POST `https://YOUR-HOST/gate/v1/record`, same credential. Body: the same fields, with `body` set to `{{ $('Gate check').item.json.text }}`, `checkedHash` to `{{ $('Gate check').item.json.hash }}` and `externalId` to `{{ $execution.id }}`.
5. Leave **On Error** on `Gate check` at its default (stop the workflow). A check that failed must never be treated as a yes.

## Make

1. **HTTP > Make a request** module. URL `https://YOUR-HOST/gate/v1/check`, Method POST, Headers: `Authorization: Bearer olg_...` (use a Keychain entry), Body type Raw, Content type JSON, Request content: `{"channel":"email","to":"{{1.email}}","kind":"service","subject":"{{1.subject}}","body":"{{1.message}}"}`. Turn on **Parse response**.
2. **Router** after it with three routes, each with a filter on `verdict`: `allowed` goes on to the send (step 3). `needs_approval` notifies you (`{{2.data.howToApprove}}`); OpenLine sends it after a person approves, so Make sends nothing. `blocked` notifies you with `{{2.data.reasons}}`.
3. The send module (Gmail, SMTP, Twilio...). Message: `{{2.data.text}}` and recipient `{{2.data.to}}`.
4. **HTTP > Make a request**, URL `https://YOUR-HOST/gate/v1/record`, same header, body with `body` = `{{2.data.text}}`, `checkedHash` = `{{2.data.hash}}`, `externalId` = the scenario execution ID.

## Check it works
- Opt a test contact out (`STOP` by text or email), run the flow: the check must say `verdict: blocked` with `suppressed` and nothing is sent.
- With approval on for that kind of message, the check says `needs_approval`, the draft appears under Approvals, and nothing is sent until a person approves it.
- Revoke the key and run again: a 401, nothing sent.
- Look in the audit log: each send shows as `external_send` under the key's name.

## Limit
If someone edits the workflow and removes the check, OpenLine cannot notice. For messages that matter, send through OpenLine itself instead.
