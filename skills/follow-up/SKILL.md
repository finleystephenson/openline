---
name: follow-up
description: Use when the user wants to follow up on outreach that got no reply, check who has replied, plan or schedule follow-ups, or run the daily or weekly check of leads that are due. Enforces at most 3 touches per lead, spaced out, each adding something new, then stops. Handles scheduling on Claude and ChatGPT, or a local due-date list.
---

# Follow up

Read `openline/business.md`, `openline/playbook.md`, `openline/leads.csv`, `openline/suppression.csv`.

## The sequence (default; playbook may adjust spacing)

| Touch | When | What it contains |
|---|---|---|
| 1 | Day 0 | The first message (from write) |
| 2 | Day 3-4, a Tue-Thu morning | One new fact for them: a new signal, a short relevant example (named and public), or a sharper version of the question. 30-100 words. |
| 3 | Day 7-10 | A last, easy-to-answer question, or a different channel (LinkedIn note if email so far). Say it is the last message. |
| after 3 | Stop | Set status `lost` (no reply). Do not send a fourth. |

- Never write "just following up", "checking in", "bumping this", "never heard back" or "thoughts?". Each touch must give the reader something they did not have.
- Touches go in the same email thread (keeps context), except touch 3 on a new channel.
- Do not follow up on the same day as a reply, or after any reply that is a no.

## Each run (what to do when invoked, scheduled or manual)

1. **Check replies first.** For every lead with status `contacted`, search the connected email tool for replies from that person or domain (and the OpenLine connector for SMS and WhatsApp replies, if connected). Classify each:
   - **Positive or question:** status `replied`; draft an answer with enquiries rules (fast, answer their question, one next step). Tell the user now.
   - **Not now / later:** note the date they gave; set the next touch for then.
   - **No / not interested:** status `lost`.
   - **Unsubscribe, "stop", "remove me", "who gave you my details", or a complaint:** add to `openline/suppression.csv` for every channel immediately, set `do-not-contact`, and tell the user. Do not argue. If they asked where you got their details, draft a short honest answer (source, lawful basis) for the user to approve.
   - **Out of office:** push the next touch to after they return.
   - **Bounce:** mark the address bad; do not retry; find the right contact or drop the lead.
2. **Find leads due** (last touch date + spacing has passed, no reply, not suppressed, not `holdout` group).
3. Run the-rules for each. Draft touch N with write's craft rules and the new fact. Save as drafts. Show the batch with reason and sources, one line each.
4. After approval and sending, update `leads.csv`: touch number, last touch date, next due date.

## Scheduling

Offer to set up a schedule once, in the host's own tool (nothing follows up without one):

- **Claude (Code, desktop, cloud):** create a scheduled task that runs the follow-up skill every weekday at about 9:00. Cloud scheduled tasks run without the computer on but need the email connector enabled for that task, and the minimum interval is 1 hour. `/loop` dies with the session; do not rely on it. In Claude chat there is no scheduler, so the user runs the skill on a day they choose, or uses a Cowork task.
- **ChatGPT / Codex:** create a scheduled task (ChatGPT web or desktop) with the prompt "Run the OpenLine follow-up skill". Desktop tasks need the computer on. Gmail-triggered tasks work on web and mobile only. The Codex CLI cannot manage schedules.
- **Gemini or anywhere without a scheduler:** keep `openline/due.md`, a plain list sorted by date (`2026-12-03 | Acme Ltd | touch 2 | channel email`). When the user opens a session, read it and show what is due today first.
- With the OpenLine connector, it can also hold due dates and nudge the user.

A scheduled run only creates drafts and a summary unless business.md says auto-send for follow-ups. Say this when setting it up.

End each run with: counts (replied, due, drafted, stopped) and 1-3 next actions.
