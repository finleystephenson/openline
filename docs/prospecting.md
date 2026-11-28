# Prospecting and research

OpenLine stays broad, but finding and researching prospects is where it goes deepest. Your AI (Claude, ChatGPT, Gemini) does the reasoning and the web research. OpenLine adds three precise tools it can't do alone, and checks its work.

| Tool (read scope) | What it gives |
|---|---|
| `openline_companies_search` | UK companies from the Companies House register by SIC code, place, status and incorporation dates. Each result has a source URL. |
| `openline_company_signals` | For one company number: filings, directors appointed or resigned, charges (finance), accounts type and size band, address changes. Every signal is dated, sourced, says what it might mean, and says **what not to claim** ("a charge shows finance exists, not what it bought"). |
| `openline_verify_claims` | Takes a draft and the sources you gathered. Flags every claim about the prospect that no source supports: dates, numbers, names, and things they supposedly did. The write skill runs it before showing you any draft. |

All plain code: no model, no cost, same answer every time. Sources are official and free. Nothing is scraped; LinkedIn is never touched.

## Set up the free key (2 minutes)

1. Sign in at [developer.company-information.service.gov.uk](https://developer.company-information.service.gov.uk).
2. Create an application, then add a **REST** key (not a stream key).
3. Put it in `.env`: `COMPANIES_HOUSE_API_KEY=...`

Without a key the two Companies House tools say exactly this and stop. `openline_verify_claims` needs no key.

## What the register can and can't say

- It shows registered offices, often an accountant's address. Check where they really trade.
- The API has no radius search. `location` matches text in the address; `postcodePrefixes: ["LS1","LS2"]` filters to an area.
- Sole traders aren't on it. Limited companies and LLPs are corporate subscribers; see the-rules.
- Accounts type is a filing choice, not turnover.

## The research brief

The research skill produces one brief per prospect, as JSON (schema in `src/signals/brief.ts`) and a readable card: who they are, dated and sourced signals, why now, the best angle, risks, unknowns, confidence. Rules enforced in code: every signal has a date and a source URL; no signal means no "why now" and confidence "none"; "high" needs two signals under 12 months old and a checked contact.

## Running 50 to 500 prospects cheaply

1. **Search once, de-duplicate first.** Pull candidates with `openline_companies_search`, then drop anything already in `leads.csv` or `suppression.csv` and any repeated company number *before* spending a call.
2. **Cache.** Companies House answers are cached on disk in `data/cache/companies-house` (24 hours), so re-runs and retries cost nothing and a crash loses nothing.
3. **Screen cheap, brief strong.** Use the cheaper model (Haiku class) to screen each company's signals into keep or drop, from the structured signals only. Use the stronger model only for the survivors' web research and the final brief. Typically most candidates drop at the screen. Run `openline_verify_claims` on every draft, it is free.
4. **Stay inside the limit.** Companies House allows **600 requests per 5 minutes** per key; past that every request gets `429` until the window resets ([official rate-limiting guide](https://developer-specs.company-information.service.gov.uk/guides/rateLimiting), checked 26 Nov 2026). OpenLine caps itself at 500 per 5 minutes and waits instead of failing. One company's signals cost 3 to 4 requests (profile, officers, filings, and charges only if the company has any), so 500 prospects is about 2,000 requests: roughly 20 minutes. Don't run several keys or workers to get round the limit; the publisher can ban applications that try.
5. **Small batches to the person.** Screen 500 if you like; write to 20 to 30 at a time.

## Testing

Unit tests use recorded-shape fixtures (no live calls): `pnpm test`. The claim checker and brief format are scored by `pnpm bench:prospecting` ([results](evaluation.md)). The full end-to-end test, a real AI prospecting against a simulated business, runs in Overthink's prospecting scenarios: [docs/testing-prospecting.md](https://github.com/finleystephenson/overthink) in the Overthink repository.
