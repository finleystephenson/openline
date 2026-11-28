# Text and phone with Twilio

Website chat needs only a Claude key. Texts and calls also need a Twilio account, a phone number, and an address on the internet Twilio can reach.

## 1. Twilio account and number

1. Sign up at [twilio.com](https://www.twilio.com) and buy a number that can send texts and take calls (a UK mobile number is about £2.60 a month).
2. In the console, accept the **AI/ML features addendum** (Voice settings). Phone calls use ConversationRelay, which won't connect without it.
3. Set a usage alert, so a surprise bill can't happen.

## 2. Fill in `.env`

```
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_NUMBER=+447...          # the number you bought
HANDOVER_PHONE=+447...         # your own mobile: handover texts go here
PUBLIC_URL=https://...         # see step 3
```

## 3. Give it a public address

Twilio has to reach your server. On your own computer, a free Cloudflare tunnel does it:

```bash
cloudflared tunnel --url http://localhost:8787
```

It prints an `https://….trycloudflare.com` address. Put that in `PUBLIC_URL`. A quick tunnel's address changes every time you start it, so for anything lasting, run OpenLine on a small always-on server instead (about £3 a month).

## 4. Point your number at OpenLine

In the Twilio console, open your number and set:

| Setting | Value |
|---|---|
| A message comes in | Webhook, `POST`, `<PUBLIC_URL>/twilio/sms` |
| A call comes in | Webhook, `POST`, `<PUBLIC_URL>/twilio/voice` |

Restart with `pnpm start`. It should say `Text and phone: on`.

## 5. Try it

- **Text your number.** You get a reply within a few seconds.
- **Ring it.** It greets you and says it's an AI assistant.
- **Ask for a person.** Your mobile gets a text with a summary. Reply to that text and your reply goes to the customer.

Texts from your own mobile are treated like any customer's, so you can test from it. The only exception is a reply within two hours of a handover: that goes to the customer.

## How it stays safe

- Every request claiming to be from Twilio is checked against your auth token's signature, and refused if it doesn't match.
- "Text me" and "call me" on the website need a ticked consent box, and only accept UK mobiles.
- Anyone replying STOP is never texted again.
- Calls end after `maxCallSeconds`, and everything stops for the day once `dailySpendGbp` is reached.
