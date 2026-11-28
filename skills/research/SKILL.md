---
name: research
description: Use when the user names one prospect (a person or company) or a lead in leads.csv and wants to know why to contact them and why now, or before writing outreach to them. Finds real, recent, checkable signals (hiring, news, filings, reviews, posts) and produces a short "why you, why now" brief with sources. Never invents.
---

# Research one prospect

Read `openline/business.md` (what we sell, proof) so you know which signals matter. Read `openline/playbook.md` if present.

## Method

Budget: 6-10 searches or page opens per prospect. Stop at 1-3 solid signals.

0. **UK limited company or LLP?** Call `openline_company_signals` with the company number first. It returns dated, sourced register signals, each with what it means and what not to claim. Keep the sources it returns; `openline_verify_claims` needs them later.
1. **Open the primary sources first:** their own website (about, news, careers, pricing, case studies), their Companies House page (UK), their LinkedIn company page or the contact's public posts, Google reviews and trade-press mentions.
2. **Signals worth finding, strongest first:**
   - Something that changed in the last 90 days: new hire or job ad, new site or location, new product, award, tender, funding, leadership change, accounts filed, new finance charge, planning application.
   - A public statement of a problem: a post, a review reply, a podcast, a job ad that describes the pain.
   - A recurring event: renewal cycles, seasonal peaks, regulation dates in their sector.
   - Peers or neighbours who bought something similar, only if the user can name them and it is public.
3. **Date everything.** A signal older than 12 months is background, not "why now". Say so.
4. **Check the contact is right.** The person's role, and that they are still there (look for a recent post or the company's team page).

## Output: a brief, as JSON and a card

Produce the brief JSON defined in `src/signals/brief.ts` (`BriefSchema`), then show the Markdown card (about 150 words). Fields: `who` (company, number, website, contact with source, type), `signals` (each with `fact`, `date`, `sourceUrl`, `sourceKind`, `meaning`, `dontOverClaim`), `whyNow` (one line citing a signal under 12 months old, else null), `angle` (a question or observation, never a pitch, else null), `risks`, `unknowns`, `confidence`, `doNotMention`.

Confidence: **high** = two signals under 12 months old and a contact you confirmed is still there; **medium** = one recent signal; **low** = background only; **none** = nothing found (then `whyNow` and `angle` are null, and that is a valid result). Save the JSON next to the lead (`openline/briefs/<company_number>.json`) so write can read it.

Update the lead's row in `openline/leads.csv`: status `researched`, and put the strongest signal and source into `reason` and `source_url`.

## Rules

- **Cite or cut.** Every claim has a URL you opened. No source, no claim. Do not write "likely", "probably" or "seems to" facts; list them under Gaps.
- **Never invent** a quote, a post, a mutual connection, a metric, an award or a funding round. If search finds nothing recent, say "no recent signal found" and suggest a different angle (a sector-level observation, or skip them). That is a valid and useful result.
- **Nothing creepy.** Business facts and public professional posts only. Do not use family, health, home address, personal social accounts, or anything the person shared in a private context. Do not reference how long you watched them ("I saw you viewed...").
- Check the same sources the contact would check on you: anything you cite must be something they would say "yes, that's public and true" to.
- Company names are not unique. Confirm by company number or domain before using a fact.

End with 1-3 next actions, normally "draft the first message with write" or "skip, no signal".
