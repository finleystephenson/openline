# The staff workspace

Where the business's people work alongside the AI. It works like a shared inbox: views on the left, conversations in the middle, the conversation on the right.

```
pnpm start
open http://localhost:8787/staff
```

Sign in with your name. A one-time code appears in the terminal running OpenLine. The owner (`ownerName` in `business.json`) is the first member of staff. The example business also starts with demo conversations; set `OPENLINE_DEMO=0` to skip them.

## Views

| View | What's in it |
|---|---|
| Needs approval | A message or action the AI wants to send, waiting for a person |
| Waiting on us | The AI asked for a person, or the customer has the last word |
| Handed to a person | Someone on the team has taken over |
| AI handling | The AI is looking after it |
| Done | Marked done |
| Leads | Prospects, with why, the sources, drafts and follow-up dates |

Each conversation is one timeline across channels (text, call, email, website chat, customers' AI assistants). The AI's messages are marked.

## Approving

A draft shows the exact text and the send gate's checks: opt-out, company or individual, consent or reply window, daily caps.

- **Approve** sends exactly what you saw. If the text changed, or the person opted out meanwhile, nothing is sent.
- **Edit** sends your version as your own message. The AI's draft is rejected with your text as the reason, so it learns from the change.
- **Reject** asks for one line. The reason is kept for learning (`openline_list_rejections`).

**Take over** pauses the AI on that conversation and gives you the composer. **Hand back** returns it. The AI reads anything you wrote on the customer's next message.

Your reply goes back the way the customer last wrote. On website chat it appears in the visitor's open chat within a few seconds, labelled "Sam from Harbour Garage" (first names only), so they know a person is answering and when they're back with the AI assistant. The visitor's page fetches it from `GET /api/chat/history`, keyed by the random chat id in their browser, which returns only their own website messages, staff replies and who is answering. Notes are never included.

Without Twilio or an email service connected, an approved message is marked "approved, not sent" and you send it yourself.

## Keys

`j` / `k` move, `a` approve, `e` edit, `r` reject, `t` take over, `Esc` cancel, `⌘↵` send.

## Staff and passwords

```
pnpm staff add "Priya Shah"
pnpm staff password "Priya Shah"     # type it, then Ctrl-D; at least 12 characters
pnpm staff list
```

There is no sign-up page. Staff can only be added from the terminal.

## Security

| Threat | Control | Test |
|---|---|---|
| Guessing a sign-in code | 10 characters from 32, single use, 10 minutes, dies after 5 wrong tries, rate-limited per address and per name | `staff.test.ts` |
| Finding out who works here | Asking for a code answers the same for any name; unknown names cost the same time as wrong passwords | ✓ |
| Making yourself staff or admin | No sign-up or admin route; staff are added from the terminal only | ✓ |
| Stolen session from the database | Only a SHA-256 of the token is stored; cookie is HttpOnly, SameSite=Strict, and Secure everywhere except plain http on localhost | ✓ |
| CSRF | Every action needs the session's token in `X-CSRF-Token`, a JSON body and a same-origin request | ✓ |
| XSS | All text is set with `textContent`; a test fails if `innerHTML` appears in `public/staff.js`; strict CSP with no inline script | ✓ |
| IDOR | Who acted comes from the session, never the request; made-up or swapped ids get a plain 404; an action can only be decided in its own conversation | ✓ |
| Secrets in the browser | Responses carry no keys, password hashes, tokens or other sessions' CSRF tokens | ✓ |
| A new way to send | Approve calls `SendGate.approve` with the payload hash you were shown: the same atomic, single-use claim as the owner's `YES <code>` text reply. The MCP connector cannot approve. | ✓ |
| No record of who did it | Approve, edit, reject, takeover, hand-back and sign-in go in the audit log with the person's name | ✓ |

Live updates come over server-sent events at `/staff/api/stream`, with a 30-second poll for drafts made by the MCP connector, which runs in its own process.
