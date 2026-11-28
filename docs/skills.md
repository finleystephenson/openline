# OpenLine playbooks: install and use

The connector is the core of OpenLine: channels, memory, the send gate, approvals, staff takeover and answers for customers' AI agents. Skills are starter playbooks on top of it: plain text files that teach your AI how to handle a kind of conversation your business has. Sales, support, bookings and enquiries come ready-made; [write your own](write-a-playbook.md) for anything else. They work with Claude, ChatGPT/Codex and Gemini. They do not need a server.

The playbooks:

| Skill | Use it to |
|---|---|
| openline-setup | Tell OpenLine about your business, goal and tools. Run this first. |
| prospect | Find companies or people from a goal, with a reason and source for each. |
| research | Find real, recent signals for one prospect: why you, why now. |
| write | Draft outreach for email, LinkedIn, WhatsApp, SMS or a call. |
| follow-up | Up to three spaced follow-ups, and a check for replies. |
| enquiries | Reply fast to people who contact you, book, and hand over to you. |
| support | Resolve order, fault, refund and complaint messages from your own policies; hand anything outside them to a person. |
| bookings | Take, move and cancel appointments through your calendar; reminders, no-show follow-up, waiting list. |
| learn | Save why you edited a draft; review what worked against a holdout group. |
| the-rules | UK email, text and phone marketing rules, checked before anything is sent. It warns; it never blocks. |

Everything is saved in an `openline/` folder on your machine: `business.md`, `leads.csv`, `playbook.md`, `suppression.csv`. In Claude chat, which has no file system, use a connected Google Doc or Sheet, or the OpenLine connector.

OpenLine drafts first. It only sends when you approve, unless you tell it to send on its own for a named channel.


## Claude (Claude Code, Claude chat, Cowork)

Claude Code:
```
/plugin marketplace add finleystephenson/openline
/plugin install openline@openline
```
Claude chat and Cowork: open Customize, then Plugins, and add the marketplace `finleystephenson/openline`, or upload the repo folder as a zip. The plugin contains only skills, so all three accept it.

Connect Gmail and Google Calendar (or Outlook) under Connectors so it can draft email and book calls. Say: "Set up OpenLine."

## ChatGPT and Codex

Codex reads skills from `.agents/skills` in a folder you work in, or from `$HOME/.agents/skills`. This repo ships `.agents/skills` as a symlink to `skills/`. Either open a clone of the repo, or copy the folders in `skills/` to `~/.agents/skills/`. If your system does not follow symlinks (Windows without developer mode), copy the folders instead.

In ChatGPT, upload the skill folders under Skills (desktop app) and call them with `@`; in Codex use `$`, for example `$openline-setup`. Connect Gmail and Calendar under Connectors in ChatGPT.

## Gemini

Gemini CLI: `gemini extensions install https://github.com/finleystephenson/openline`. The extension's skills folder is picked up automatically. Gemini's own tool names differ, but the skills never name tools: they ask for "the connected email tool". Gemini CLI needs an MCP server for email and calendar, such as a Google Workspace extension.

The Gemini app (Gems) has no install. Paste the text of `skills/openline-setup/SKILL.md` into a Gem, then `skills/write/SKILL.md` into another, and so on. Gems can draft but cannot keep the `openline/` files, so state will not carry between chats.

## Any other agent

`npx skills@latest add finleystephenson/openline` copies the skills to many agents' folders. Use one install method per agent or you will get duplicates.

## Your own playbook

Copy `skills/_template/SKILL.template.md` to `skills/<name>/SKILL.md` and follow [write-a-playbook.md](write-a-playbook.md).

## What the skills cannot do alone

Skills cannot make phone calls, send SMS or WhatsApp, answer inside five minutes while you are asleep, or keep a lead memory in chat. The optional OpenLine connector (MCP) adds those. When it is connected, the skills use it for phone, SMS, WhatsApp, approvals and memory. Without it they work with local files and your email and calendar.

## Scheduling follow-ups

- Claude: create a scheduled task that runs "OpenLine follow-up" each weekday morning. Cloud scheduled tasks run without your computer and need the email connector enabled on the task.
- ChatGPT: create a scheduled task with the same prompt. Desktop tasks need the computer on.
- Elsewhere: OpenLine keeps `openline/due.md` and shows what is due when you start.

## Worked set-ups

See `recipes/`: a solo owner, a van dealership using Companies House, an agency, a data team, five-minute enquiry replies, and support and bookings around the clock.

## Law

The skills include UK PECR and UK GDPR checks (the-rules) and link the ICO pages. They are guidance, not legal advice.
