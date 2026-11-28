---
name: write
description: Use when the user wants a first outreach message drafted to a prospect or lead, on any channel (email, LinkedIn connection note or message, WhatsApp, SMS, call opener or voicemail), or wants an existing draft improved. Applies cold-outreach craft rules, reads the local playbook first, runs the-rules checks, and shows the reason and sources with every draft. Drafts first; sends once the user approves, or on its own where the user has switched that on.
---

# Write outreach

## Before drafting

1. Read `openline/business.md`, `openline/playbook.md` (the user's own learned preferences; they override the defaults below), and the prospect's research. No research and no signal? Run research first, or tell the user the draft will be generic and likely to underperform.
2. Run the-rules for this contact and channel. If it warns, show the warning above the draft; proceed if the user says so.
3. **Check the claims before you show anything.** Call `openline_verify_claims` with the draft and every source from the research brief (each signal's `sourceUrl` with its fact text, the contact page, the website text you used). Put the sender's own name, firm and address in `allow`. Fix or cut every flagged sentence and check again. Show the draft only when it passes, or say plainly which flagged line you could not source and why you kept it. A pass means a source you gathered says it, not that the source is right.

## Craft rules (defaults; the playbook may override)

**Email**
- 25-100 words in the body. Fewer is fine. Over 100 loses replies.
- Subject: 1-6 plain words that look like internal mail ("Fleet renewals", "Quick question on <thing>"). No emoji, no caps, no "Opportunity", no "Following up".
- Opening line: the real signal, stated as a fact about them, with no flattery ("Saw the two new depots in the March filing"). Never "I hope this finds you well", "I came across your profile", or "I noticed your company".
- Then one sentence on the problem that signal often creates, in a concrete scene the reader recognises, not an abstract benefit.
- Then one sentence of who we are, with proof only from business.md. If there is no named proof, leave it out. Never invent results or logos.
- Ask: one low-effort interest question ("Is that something you are looking at this year?" or "Worth a short conversation?"). Not "Thoughts?", not "30 minutes this week?" cold. Offer a specific time only after they show interest.
- Plain words, reading age about 11, no buzzwords, one idea.
- Plain text, no images, no tracking pixels, one link at most (preferably none).
- Sign with the sender's real name. End with the opt-out line required by the-rules.

**LinkedIn**
- Connection note (max 300 characters, and it may be left blank): a reason to connect, no pitch, no ask. After they accept, a 2-3 sentence message that asks one question.
- Do not pretend you have met, share a group, or "stumbled on" them unless true.

**WhatsApp / SMS** (only to people who gave that number for this purpose, or who contacted you first; cold marketing by text to individuals needs consent. See the-rules)
- Under 40 words. Say who you are and why in the first line. Opt-out in every marketing text ("Reply STOP to opt out"). One question. No links in a first message.

**Call opener / voicemail**
- 2 sentences, spoken: name and company, the reason they are getting a call (the signal), then permission ("Is now an OK time for 30 seconds?"). Voicemail: name, reason, number twice, under 20 seconds. Check TPS/CTPS first (the-rules). Say who is calling and give the number.

**Never**
- Fake familiarity ("we spoke last week"), fake urgency, fake scarcity, fake replies ("Re:"), fake forwards, invented mutual connections, or claims about results the user cannot prove.
- Ask the recipient to forward the message or name friends.
- Hide that the user's business is behind it.

## Output for every draft

```
Channel / To / Subject
<message>

Why this message: <the signal and the angle, one line>
Sources: <URLs for every fact used>
Checks: claims verified (openline_verify_claims: pass), word count, subscriber type, opt-out included, suppression list clear
Flags: <anything the user should verify before sending>
```

Offer one alternative only when the angle is genuinely uncertain.

## Sending

- Default: save as a draft in the connected email tool (or hand over the text for other channels) and wait for the user's approval. Update the lead's status to `drafted`.
- Send only when the user approves that specific message, or business.md says send-on-its-own for this channel and message type. If the OpenLine connector is connected, use its approval queue for SMS, WhatsApp and calls.
- Scale is fine: the user can approve a whole batch at once, as long as every message in it was written for its recipient and passed its own checks. What never happens is one template blasted to a list.
- After sending, set status `contacted`, record the date, and set the first follow-up due date (see follow-up).

End with 1-3 next actions.
