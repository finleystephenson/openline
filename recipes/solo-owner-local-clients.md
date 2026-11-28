# A solo owner finding local clients

Who: Priya runs a one-person bookkeeping practice in Leeds. She wants 5 new small-business clients by the end of March. She uses Claude with Gmail and Google Calendar connected.

## Set up (15 minutes)
1. Install the skills (docs/skills.md). In a new folder called `openline-work`, say: "Set up OpenLine."
2. Answer the setup questions. The two that matter most: her best three clients and why they stayed, and one real email she wrote that sounded like her. Proof: "Registered with a professional body (link)", not invented testimonials.
3. Sending mode: draft and wait for approval.

## Find people
Say: "Find 25 limited companies within 10 miles of Leeds, incorporated in the last 18 months, in retail, trades or hospitality. Use Companies House."
- New companies are the best signal for her: they just filed for the first time and need accounts set up.
- Get a free Companies House API key (developer.company-information.service.gov.uk) and paste it when asked. If she would rather not, the skill falls back to web search.
- Result: `openline/leads.csv`, each row with a reason ("incorporated 14 Oct 2026, SIC 56102, registered office is an accountant, trading from Chapel Allerton per their site") and a source link. About 1 in 5 are held back as a holdout.

## Research and write
"Research the top 5, then draft emails." For each, she sees: why you, why now, sources, then a 60-word draft ending with "Are you set up for bookkeeping yet?" and a one-line opt-out. She edits two drafts. OpenLine asks "why?" in one line and saves "Never open with the incorporation date, it feels like surveillance" to her playbook.

## Follow up and measure
"Schedule follow-ups for weekdays at 9." Claude cloud scheduled task, or she says "follow up" on Monday mornings. Touch 2 after 3-4 days with something new; touch 3 is the last. After four weeks: "What worked?" She gets counts against the holdout, and "too few to conclude" if that is the truth.

## Enquiries
Her website form emails her. "Check my inbox for enquiries and draft replies" every morning, or the OpenLine connector answers within minutes (recipes/five-minute-replies.md).
