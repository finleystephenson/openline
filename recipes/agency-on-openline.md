# An agency building its own system on OpenLine

Who: a 4-person marketing agency that wants to run outreach for 6 clients under its own brand.

## Idea
OpenLine is skills (text) plus an optional connector. Both are open source. The agency forks the repo, adds its own know-how, and gives each client a folder.

## Steps
1. Fork the repo. Keep `skills/` and add `skills/<agency>-house-style/SKILL.md` for the agency's voice rules, banned phrases and sector knowledge (for example "dental practices: never mention NHS contracts").
2. One working folder per client, each with its own `openline/business.md`, `leads.csv`, `playbook.md`, `suppression.csv`. Never share a playbook between clients; it holds what that client's market taught.
3. Each client's own sender details go in their `business.md`. The agency is the sender's agent, not the sender. Check the legal position with a solicitor. The client is usually the "instigator" and the agency is jointly responsible.
4. Run weekly: `prospect` -> `research` -> `write` -> approval by the client or the agency's account manager -> `follow-up`. Use the connector's approval queue so the client can approve from their phone.
5. Report to clients from `learn`: sends, replies, positives, response times, holdout comparison. If it is too early to conclude, say so. Do not invent results to please a client.
6. Extend: add a skill (for example `case-study-request`) as a plain folder with SKILL.md; the install docs pick it up.

## Warnings
Do not pool leads or suppression lists across clients, and do not use the connector's phone numbers for clients who have not given consent to call. Each client's suppression list must still be checked by the agency when it works for a competitor in the same area.
