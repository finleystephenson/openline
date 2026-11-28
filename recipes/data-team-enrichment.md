# An enrichment workflow for a data team

Who: a data company that sells company lists. It wants a repeatable way to add verified reasons and signals to a list of 500 companies, without inventing anything.

## Steps
1. Put the list in `openline/leads.csv` with at least `company` and `company_number`. Setup can be minimal: business.md with the goal "enrich with signals", no sender details needed if nothing will be sent.
2. Run `prospect` in enrich mode: "For each row, look up Companies House: status, SIC codes, incorporation date, last accounts, officers, charges. Add columns. Do not search the web yet." API limit: 600 requests per 5 minutes, so batch about 100 companies per run and keep going the next run. Say this to the user.
3. Run `research` on rows the data team chooses. Each signal needs a URL and a date. Rows with no signal get `no recent signal found`, never a guess.
4. Spot check: sample 20 rows and open each source by hand. If more than 1 in 20 is wrong, stop and fix the method; do not scale up.
5. Export the CSV. Columns the team can rely on: `reason` and `source_url` always populated; anything inferred is prefixed "inferred:".
6. If the list will be used for marketing, the data team must still record each contact's source and lawful basis and screen against suppression lists (the-rules).
## What not to do
No scraping behind logins, no bulk personal data on sole traders, no guessed emails.
