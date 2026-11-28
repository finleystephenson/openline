# How AI assistants find businesses

Short version: they lean on what other places say about you, and on clear facts they can check. Nothing here is a guaranteed ranking trick.

## What the evidence says

- **AI is already part of local discovery.** BrightLocal's February 2026 consumer survey says AI assistants influence about 45% of local discovery. The same survey found most people trust AI answers about as much as reviews, but many cross-check them. (A vendor survey, so treat it as direction.)
- **AI answers lean on third-party sources**, not only a business's own site (arXiv 2509.08919). Consistent listings, reviews and mentions elsewhere matter as much as your own page.
- **Agents are starting to buy.** Gartner (November 2025) forecasts AI agents will take part in about 90% of B2B buying by 2028. Forrester expects at least 20% of B2B sellers to face buyer agents in 2026. Both are forecasts. For consumers, protocols such as ACP (OpenAI and Stripe), UCP (Google and Shopify, January 2026) and AP2 (Google) exist, mostly for online shops. I found nothing yet on small-business-to-agent selling.

## What OpenLine does about it

1. **A facts page agents can read:** `/llms.txt`, a plain-text summary in the proposed llms.txt format (llmstxt.org). Honest limit: I could not confirm that the big AI providers read these files today. It costs nothing and people can read it too.
2. **schema.org JSON-LD:** `/business.jsonld` (LocalBusiness, or any type you set: opening hours, services, contact, booking link). Search engines have used schema.org for years. Only fields found in your own files are included; nothing is guessed.
3. **An endpoint that answers agents** from those same facts, with a source on every answer ([agents.md](agents.md)).

## What you still have to do

Put the files on your own site (`pnpm export-profile`), keep your Google Business Profile and other listings saying the same thing, and ask happy customers for reviews. OpenLine can't do those for you, and they are likely the bigger part of being recommended.

Sources: Expanza research note, 26 November 2026 (section 6); BrightLocal consumer survey, February 2026; arXiv 2509.08919; Gartner, reported by Digital Commerce 360, 28 November 2025.
