---
name: prospect
description: Use when the user wants to find companies or people to contact from a goal, such as "firms near Leeds that bought fleet vans 2-4 years ago" or "owners of dental practices in Cumbria". Builds a small, sourced lead list using web search and free public data such as the UK Companies House API. Not for researching one known prospect in depth (use research) or writing messages (use write).
---

# Prospect

Read `openline/business.md` first. If missing, run openline-setup. Read `openline/playbook.md` and `openline/suppression.csv` if they exist.

## Principles

- **Small and sourced.** Default batch: 20-30 leads, never more than 50 per run. Vendor data, direction only: 5.8% reply under 50 recipients vs 2.1% at 500+.
- **Every lead carries a reason and a source URL.** The reason says why this company fits the goal ("registered 2022, SIC 49410 freight, two vans on the MOT history..."). If you cannot name a source you opened, do not add the lead.
- **Never invent contact details.** Use only emails, phones and names you found on a page. Never guess `firstname@domain`. Say "no contact found" and give the company site or switchboard instead.
- Dedupe against the existing `leads.csv` and the suppression list.

## Steps

1. Restate the goal as a search: who (type, size, place), what signal makes them a buyer now, and what disqualifies. Confirm in one line if ambiguous. Do not ask more than 2 questions.
2. **Find candidates**
   - Web search: trade directories, local news, planning notices, job ads, association member lists, Google Maps listings, review sites. Search for the signal, not the sector (for example "now hiring drivers" implies fleet growth).
   - **Companies House (UK, free, official).** Use `openline_companies_search` (SIC codes, place, `postcodePrefixes`, status, incorporation dates), then `openline_company_signals` on the best few. They need a free key in `COMPANIES_HOUSE_API_KEY`; if the tool says it is missing, give the user the 2-minute steps from docs/prospecting.md and carry on with web search. Results are cached and rate-limited for you. Without the connector, the same data is at find-and-update.company-information.service.gov.uk/advanced-search.
   - A charge is a strong buying signal, but it shows finance exists, not what it bought. Each signal comes with a `dontOverClaim` note: obey it.
   - Companies House shows registered offices, often the accountant's address. Check the real trading location on the company's own site before saying "near Leeds".
   - Batches of 50+: follow docs/prospecting.md (de-duplicate first, screen cheaply, brief the survivors).
3. **Classify each lead** for the-rules: limited company / LLP (corporate subscriber), sole trader or partnership (individual), or unknown (treat as individual). Record it.
4. **Score lightly:** fit (matches the goal), signal (something recent), reachability (a real contact route). Drop leads with weak fit. Say how many you dropped and why in one line.
5. **Save.** Append to `openline/leads.csv` (create with header if new), or to the connected spreadsheet if one is connected and the user prefers that. Columns:
   `id,company,company_number,website,contact_name,contact_role,contact_route,subscriber_type,reason,source_url,signal_date,status,group,added,touch,last_touch,next_due,received_at,answered_at`
   - `status`: new, researched, drafted, contacted, replied, booked, won, lost, do-not-contact.
   - `group`: assign roughly 1 in 5 leads to `holdout` (no outreach, only tracked) when the user has 20+ leads, so learn can later compare. Tell the user in one line why. Everything else is `test`.
6. Show the user a short table (company, reason, source) of the top 10, with the file path.

## Do not

- Scrape logged-in pages, bypass paywalls or terms of service, or buy lists.
- Pull personal data you do not need (home addresses, personal social profiles of sole traders).
- Present guesses as facts. Mark any inference "inferred:" in the reason.

End with 1-3 next actions: normally "research the top 5", then "draft for the ones researched".
