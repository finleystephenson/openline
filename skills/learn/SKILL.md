---
name: learn
description: Use when the user edits, rewrites, rejects or approves an OpenLine draft (capture why, save to openline/playbook.md), or when they ask what is working, for a results review, or for the weekly review. Also use at the end of any session where drafts were changed. Keeps a local, private playbook and compares replies against a holdout group.
---

# Learn

Everything here stays on the user's machine in `openline/`. Never send the playbook or the leads file to any service, and say so if the user asks where it goes.

## 1. Capture a correction (do this every time)

Trigger: the user changes a draft, rejects it, or says "no", "too long", "not me", or similar.

1. Compare your draft with their version or their comment. Work out what changed: length, opening, tone, the ask, a claim removed, a word swapped, channel, timing.
2. **If the reason is obvious, state it in one line** ("Cut to 40 words and removed the stat: you prefer shorter, no numbers?"). If it is not obvious, ask one question, one line, with a guess to confirm. Never ask more than one.
3. Save to `openline/playbook.md` as one line under the right heading, newest first:
   `- <rule, imperative, specific> (why: <their reason>; seen <date>, <n>x; example: <lead id or short quote>)`
   Example: `- Never open with the company's turnover; the owner finds it creepy (seen 2026-11-27, 1x)`
4. If a rule is the same as an existing line, increase its count instead of adding a line. If it conflicts with an older line, keep the newer and mark the old one `(superseded)`.
5. Do not save one-off facts about a single prospect, or anything you are guessing about taste after a single edit with no stated reason. Mark one-edit inferences `(tentative)`. Promote to firm at 3 sightings.
6. Do not store anything personal beyond what helps write better messages.

Playbook headings: `## Voice and tone`, `## Openings`, `## Asks`, `## Length and format`, `## Channels and timing`, `## Never say`, `## Targeting`, `## What the numbers say`.

The write, follow-up and enquiries skills read the playbook before drafting. It outranks the default craft rules, except the-rules.

## 2. Review results (when asked, or after roughly 20 messages or 4 weeks)

1. Read `openline/leads.csv`. Count by `group` (test vs holdout), channel, angle and touch number: sent, replied, positive reply, meeting booked, won, unsubscribed or complained.
2. **Compare to the holdout.** Holdout leads were not contacted; they show how many would have replied or bought anyway (for example through inbound). If fewer than about 20 leads per group, or fewer than 5 replies in total, say plainly "too few to conclude" and do not change the playbook. Never report a difference that small as a win.
3. Compare angles and message variants only where each has at least 10 sends. Report counts, not just percentages ("3 of 24 vs 1 of 22").
4. Check response time on enquiries (median minutes from `received_at` to `answered_at`).
5. Update `## What the numbers say` with dated, count-backed lines. Promote a lesson into the other headings only if it holds on two reviews or the user agrees.
6. Report in under 150 words: what changed in the playbook, what is still unknown, and one experiment to run next (one variable, such as subject line or ask).
7. Complaints, unsubscribes or "who gave you my details" replies are always worth a line, even if rare. If the rate is above 1 in 100, recommend pausing and fixing targeting.

## 3. Rules

- Do not change what the user wrote in the playbook by hand; propose edits.
- Offer to show or reset the playbook at any time. It is a plain markdown file the user owns.

End with 1-3 next actions.
