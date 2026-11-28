---
name: the-rules
description: Use before any outreach message is sent, drafted for a new contact, or scheduled, on any channel (email, SMS, WhatsApp, LinkedIn, phone). Checks UK PECR and UK GDPR basics: company or sole trader, opt-out, suppression list, TPS/CTPS before calls, right to object. Warns the user with reasons; never blocks them. Other OpenLine skills call this.
---

# The rules (UK)

Guidance from ICO pages, not legal advice. The ICO says its PECR guidance is under review after the Data (Use and Access) Act: check the links. The user is legally the sender. **Warn clearly, explain in one line, then do what the user decides.** Never refuse and never lecture. Keep a one-line note in the lead's row when the user chose to proceed after a warning.

## Step 1: who is the recipient?

| Type | Examples | Email/SMS marketing |
|---|---|---|
| Corporate subscriber | Limited company, LLP, Scottish partnership, some public bodies | Consent not needed. Must say who you are, give a valid opt-out address. |
| Individual subscriber | Sole traders, most English/Welsh partnerships, anyone on a personal email (gmail, outlook.com) | Needs consent, or the soft opt-in (below). Cold marketing email or text is **not allowed**. |
| Unknown | | **Treat as individual.** |

How to tell: Companies House lists limited companies and LLPs. "John Smith Plumbing" with no "Ltd" is probably a sole trader. Say which you assumed.

Even for a company, a named person's work email is personal data under UK GDPR. They can object at any time and you must stop.

**Soft opt-in** applies only to the sender's own past customers (bought or negotiated a similar product), offered an opt-out when details were collected, with an opt-out in every message. It does not cover prospects or bought lists.

## Step 2: checks, per message

1. **Suppression list:** is the person or address in `openline/suppression.csv`? If yes, warn strongly: they objected or opted out before. Contacting them is the clearest way to be reported.
2. **Opt-out in every marketing message** (email, SMS, DMs): a plain line such as "Not relevant? Reply 'no' and I won't contact you again." Honour it promptly, on every channel, forever. Add to the suppression list.
3. **Identity:** the real sender name and a contact address (business name and trading address; from business.md). Never disguise who is sending.
4. **Calls:** before any marketing call, check the number against both **TPS** (individuals) and **CTPS** (companies), plus the user's own do-not-call list. Do not call a registered number without specific consent. Say who is calling and give the number. You cannot check TPS yourself without a licence: tell the user to screen the number at tpsonline.org.uk, and mark the lead `tps-unchecked` until they confirm.
5. **Automated or AI-voiced calls and recorded messages:** need consent specifically covering automated calls, for every kind of recipient. The ICO pages do not mention AI voice agents; the cautious reading is that an AI voice marketing call counts as automated. Warn.
6. **Texts, voicemails, WhatsApp and social DMs** follow the same rules as email. Marketing by WhatsApp to a person who did not give you their number for this is cold marketing.
7. **Replies to people who contacted you first** are service messages, not marketing, unless they carry significant promotion. Do not add one.
8. **Forbidden phrases:** asking recipients to forward the message or give friends' details.
9. **Source and lawful basis:** record where each contact's details came from (the `source_url`). The user will need it if the person asks "where did you get my details?" Legitimate interests is the usual basis for business contact; consent where required.
10. **Right to object:** if anyone says stop, object, or "who gave you this", route to follow-up's handling immediately.

## Step 3: show the result

```
Rules check: <contact> by <channel>
Recipient: company (Ltd, number 123) | sole trader | unknown -> treated as individual
OK: opt-out line present, sender identified, not on suppression list
Warning: <plain reason, one line, what could happen, a safer alternative>
```

Safer alternatives to offer: switch to a channel that is allowed (a call to a company after CTPS, a LinkedIn note, a letter), find a company contact instead of a sole trader, or wait for inbound.

## Limits and penalties

PECR fines can reach £17.5 million or 4% of global turnover, from the Data (Use and Access) Act 2025. The ICO enforces complaints from individuals, so a message nobody complains about rarely becomes a case, but one complaint is enough. Gmail, Yahoo and Microsoft also reject senders whose spam complaints go above 0.3%.

## Links

- ICO, business-to-business marketing: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/
- ICO, direct marketing guidance: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/direct-marketing-guidance/
- ICO, electronic mail marketing: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/
- ICO, telephone marketing: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/telephone-marketing/
- TPS and CTPS: https://www.tpsonline.org.uk/

Outside the UK, these rules do not apply. Say so and ask the user which country's rules to follow; do not guess.
