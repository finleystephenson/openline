# Gate API

The send gate as a service, for tools that send on their own: n8n, Make, a script. Ask first, send what it says, then record it.

**Honest limit.** This cannot stop a send the other tool makes. It is a check the tool agrees to ask and a record it agrees to write. Mail OpenLine sends itself (see [email](email.md), [text](twilio.md)) is fully gated; this is the weaker path, like the Gmail connector.

## Get a key

```
pnpm staff gate-key add "n8n"       # prints the key once: olg_...
pnpm staff gate-key list
pnpm staff gate-key revoke "n8n"    # stops it at once
```

One key per integration. Keys are 32 random bytes, stored only as a SHA-256 hash, and shown once. Put it in the tool's secret store, never in a workflow's text.

Every call needs `Authorization: Bearer olg_...`. Limits: 60 calls a minute per key (429 after that) and 10 wrong keys a minute per address. A key can check and record. It cannot approve, create consent, remove an opt-out or read anything, so a stolen key can at most use up the daily caps and fill the audit log with its own name on it.

## POST /gate/v1/check

Would this be allowed? Nothing is sent. Same rules as everything else: opt-outs, consent, caps, paused, disclosure, opt-out lines.

```
curl -s https://YOUR-HOST/gate/v1/check \
  -H "Authorization: Bearer $OPENLINE_GATE_KEY" -H "Content-Type: application/json" \
  -d '{"channel":"email","to":"pat@example.com","kind":"service","subject":"Your van","body":"Your van is ready."}'
```

```
{ "verdict": "allowed", "reasons": [], "notes": [],
  "kind": "service", "to": "pat@example.com", "subject": "Your van",
  "text": "Your van is ready. ...", "hash": "9f2c..." }
```

`verdict` has three values:

| verdict | meaning | what the tool does |
|---|---|---|
| `allowed` | Nothing stops it. | Send `text`, then call `/record`. |
| `needs_approval` | The business wants a person to read it first. It is now queued as a draft, with an `approvalId` and `howToApprove`. | **Do not send it.** A person approves it in the staff workspace and OpenLine sends it itself, through the gate. Poll `GET /gate/v1/approvals/:id` to see the result. |
| `blocked` | The rules say no. `reasons` lists why (`suppressed`, `no_consent`, `cap_contact`, `paused`...). | Don't send. |

```
{ "verdict": "needs_approval", "approvalId": "Ac826bfc7abe7f7df", "approvalStatus": "pending",
  "howToApprove": "A person approves it in the staff workspace (https://YOUR-HOST/staff, Approvals). OpenLine then sends it itself...",
  "text": "...", "hash": "..." }
```

- Asking again about the same message reuses the queued draft rather than adding another.
- **Send `text`, not your own `body`.** The gate may add the opt-out line, the AI disclosure and sign-off. Sending different text records as non-compliant.
- `kind` is decided by the gate: "service" only if the contact wrote to us in the last 7 days; otherwise marketing, whatever you said.
- `author`: `"ai"` (default; adds disclosure) or `"automation"` for plain software such as a reminder.
- `to` is an email address or a phone number in `+44...` form. A new address becomes a contact with no consent. Only the owner can add consent.
- To let a class of message go without a person, the business sets that approval to `"off"` in `business.json`; then `allowed` comes back.

## GET /gate/v1/approvals/:id

```
curl -s https://YOUR-HOST/gate/v1/approvals/Ac826bfc7abe7f7df -H "Authorization: Bearer $OPENLINE_GATE_KEY"
```

```
{ "approvalId": "Ac826bfc7abe7f7df", "status": "sent", "sentByOpenline": true, "sendItYourself": false }
```

`status` is `pending`, `sent`, `rejected`, `failed`, `blocked` or `approved_manual`. `sendItYourself` is true only for `approved_manual`: approved, but OpenLine has no way to send on that channel, so the tool sends `text` and then calls `/record`. It returns the status only, never the text or address.

## POST /gate/v1/record

Tell OpenLine what you sent. It is re-checked, counted toward the daily caps, and written to the audit log under your key's name.

```
curl -s https://YOUR-HOST/gate/v1/record \
  -H "Authorization: Bearer $OPENLINE_GATE_KEY" -H "Content-Type: application/json" \
  -d '{"channel":"email","to":"pat@example.com","kind":"service","subject":"Your van","body":"<the text you sent>","checkedHash":"9f2c...","externalId":"n8n-exec-42"}'
```

```
{ "recorded": true, "compliant": true, "reasons": [], "notes": [], "hash": "9f2c...", "kind": "service" }
```

`compliant: false` means what was sent broke a rule (the contact had opted out, the opt-out line was missing). It is logged with the reasons so the owner sees it. Record every send, even blocked ones you sent anyway: an unrecorded send does not count toward the caps.

Errors: 400 invalid body or address, 401 no or wrong key, 429 rate limited.

See [recipes/n8n-and-make.md](../recipes/n8n-and-make.md).
