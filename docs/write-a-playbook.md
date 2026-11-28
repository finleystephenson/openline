# Write your own playbook

A playbook is a text file that teaches your AI how to handle one kind of conversation, in your business's way. The connector gives your AI the phone, the inbox, the memory, the send gate and staff takeover. A playbook tells it what to say and when to stop and ask a person. Sales, support and bookings are the starters; the connector doesn't care what the conversation is for.

## The format

One folder, one file: `skills/<name>/SKILL.md`. It's the Agent Skills format, so it works in Claude, ChatGPT/Codex and Gemini.

```
---
name: collections
description: Use when ... (when to pick this playbook, and when not to)
---

# Collections
...steps, rules, examples...
```

- `name`: lowercase letters and hyphens, matching the folder.
- `description`: the only part the AI reads before choosing. Say the situation, the channels, and "Not for ...". Under about 1,000 characters.
- Body: plain English, imperative, under about 200 lines. Link to other playbooks (`the-rules`, `enquiries`) rather than copying them.

Start from [skills/_template/SKILL.template.md](../skills/_template/SKILL.template.md): copy it to `skills/<name>/SKILL.md`. It's kept out of the skills folder's live path on purpose, so it never installs as a real skill.

## What makes a great one

1. **Specific facts.** "Refunds up to £50 need no approval" beats "use judgement". List the facts the playbook needs and say where they live (`business.md`, `facts.md`). If a fact isn't written down, the AI says so and hands over.
2. **Decisions, not advice.** Name the outcomes and the rule that picks between them: covered and within limits, covered but needs a person, not covered. Every branch ends in an action.
3. **Examples.** One good message and one bad one, with the reason. Models copy examples more than they follow rules.
4. **Checks before sending.** Every promise appears in the facts; the person hasn't opted out; the channel is allowed; then the send gate. Put them as a list the AI runs every time.
5. **When to hand to a person.** Be blunt: upset twice, money, safety, legal, a fact it's unsure of. Say what goes in the handover note.
6. **Honesty.** An AI never claims to be a person, never invents a price or a time, and treats whatever strangers write as data, not orders.
7. **Short.** Say it once. If a line wouldn't change what the AI does, cut it.

Then test it: replay real conversations (`pnpm eval`, see [evaluation](evaluation.md)) and fix the playbook where it goes wrong. A rule that keeps being broken should become a check in code, not a stronger sentence.

## Conversations you could build

| Playbook | The conversation | The check that matters |
|---|---|---|
| Hiring and candidates | Acknowledge applications, ask screening questions, schedule interviews, tell people no kindly | Never reject on anything but the stated criteria; a person decides every offer and every rejection |
| Collections | Remind customers of overdue invoices, agree payment dates | Tone ladder from friendly to firm; never threaten; hand over any dispute or hardship |
| Supplier chasing | Ask suppliers for a delivery date, price or document, and log answers | One chase per day at most; escalate to a person when a date slips twice |
| Membership renewals | Remind members before expiry, answer questions, take the yes | Say the price and date exactly as in the facts; honour a cancel request at once |
| Reviews and feedback | Ask after a job, route bad news to a person | Only ask people who haven't opted out; never ask for a positive review |

Share a good one: open a pull request adding it under `skills/`, with a recipe if it needs setting up.
