---
name: openline-setup
description: Use first, before any other OpenLine skill, or when the user says they want to find customers, get leads, write outreach, answer enquiries or set up OpenLine, and no openline/business.md exists yet (or they want to change it). Interviews the user about their business, goal and connected tools, then saves openline/business.md.
---

# OpenLine setup

Goal: one file, `openline/business.md`, that every other OpenLine skill reads. Do not start prospecting or writing until it exists.

## Steps

1. Look for `openline/business.md`. If it exists, show a 5-line summary and ask what to change. Stop there.
2. If the user gave a website, a LinkedIn page or a pitch deck, read it first and pre-fill answers. Ask only for what is missing or unclear. Maximum 6 questions per message.
3. Cover these, in this order:
   - **Sells:** what exactly, at what price range, to whom. One sentence each. Push back on "everyone".
   - **Best customer:** the last 2-3 customers they were happiest with and why. Real names are fine; they stay local.
   - **Proof:** named, checkable facts only: a customer who agrees to be named, a public review (with link), a certification, years trading, a number they can show evidence for. If they have none, write "none yet" and never invent any. Outreach will lead with the prospect's situation instead.
   - **Tone:** ask for one real email or message they wrote that sounded like them, or two adjectives. Save the sample, not the adjectives alone.
   - **Goal:** new customers, leads to chase, or faster replies to enquiries (any mix). Ask for a number and a date ("5 new clients by end of March").
   - **Sender details (needed for UK law):** legal business name, trading address, and the name outreach comes from. Sole trader or limited company.
   - **Limits:** anything they never want said or done; places or sectors to avoid; whether to ever contact existing customers.
   - **Sending mode:** default is "draft, wait for my approval". Only record "send on its own" if they say so in their own words, and say which channels and which message types it covers (for example "replies to enquiries only").
4. **Detect connected tools.** Look at what the host has connected: email, calendar, CRM or spreadsheet, web search, and the OpenLine connector (phone, SMS, WhatsApp, approvals, memory). List each as connected or not. For anything missing that matters for their goal, say what it unlocks in one line and how to add it (see docs/skills.md). Never block on a missing tool; fall back to local files.
5. Write `openline/business.md` using the template below. Create `openline/` if needed. If the host cannot write files (chat without a file system), keep it in the connected document or notes tool, or in the OpenLine connector's memory, and say where.
6. Also create empty `openline/playbook.md` (heading only), and `openline/suppression.csv` with header `contact,channel,date,reason`.
7. End with 1-3 next actions, normally: "run prospect for <their goal>", or "run enquiries to set up your 5-minute reply".

## Template

```markdown
# <Business name>
Updated: <date>

## What we sell
## Best customers (and why)
## Proof (named and checkable only)
## Voice (sample message below)
> <their own words>
## Goal (number, date)
## Sender
Legal name / address / type (company, sole trader) / sign-off name
## Limits
## Sending mode
draft-and-approve | auto for: <channels and types>
## Connected tools
email: ... | calendar: ... | CRM/sheet: ... | OpenLine connector: ... | web search: ...
```

Keep it under one page; every line must change what gets written or who gets targeted.
