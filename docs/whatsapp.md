# WhatsApp

Researched 26 Nov 2026. This is not legal advice. Meta changes these terms often: read the current terms before you switch WhatsApp on.

## Short answer

OpenLine is a business-specific assistant: it answers for one business, about that business, and hands over to a person. Meta's January 2026 change targets **general-purpose AI assistants** (the ChatGPT or Copilot kind), not this. So OpenLine can use the WhatsApp Business Platform. A WhatsApp transport is included, **off by default**, behind the send gate.

## What the January 2026 change was

- In October 2025 Meta changed the WhatsApp Business Solution Terms to bar "AI providers" from using the Business API when a general-purpose AI assistant is the main thing on offer. It applied to new providers from 15 October 2025 and to existing ones from 15 January 2026. Meta's stated line: the Business API is there "to help businesses provide customer support and send relevant updates", and businesses using AI for customer service are not covered. (TechCrunch, 18 Oct 2025, quoting Meta; the AI-provider clause itself was not readable from Meta's pages by our fetcher, so check the clause text yourself.)
- The rule is about what the product is, not whether it contains AI. A restaurant's booking bot, or a garage's front desk, is customer support with AI inside. A bot that answers anything for anyone is the thing that is banned.

## Europe and the UK

- **Italy:** the competition authority (AGCM) ordered Meta on 24 Dec 2025 to suspend the ban in Italy. Meta then allowed such chatbots there.
- **EEA (EU plus Norway, Iceland, Liechtenstein), except Italy:** the European Commission opened an antitrust case on 4 Dec 2025, sent a Statement of Objections in Feb 2026, and on 9 June 2026 adopted interim measures ordering Meta to restore free access for rival AI assistants while the case runs. Meta said it would appeal. Meta had charged a fee from 4 March 2026, which the Commission said had the same effect as the ban.
- **UK:** we found no UK order. The Commission's decision covers the EEA only. Treat the UK as "Meta's terms apply as written", which for OpenLine means allowed, because it is business-specific.
- All of this concerns general-purpose assistants. It does not change what OpenLine may do, but it can change what a different kind of assistant may do.

## What OpenLine may and may not do on WhatsApp

Allowed:
- Answering customers who message the business, with AI, inside WhatsApp's 24-hour customer service window. WhatsApp's own terms allow automation there, provided a person can be reached (OpenLine's "bring in a person" does that).
- Replies and follow-ups the send gate allows: not suppressed, within caps, consent where marketing.

Not allowed, or not built:
- Presenting OpenLine as a general-purpose assistant on WhatsApp (answering anything, for anyone). Keep the facts file about one business.
- Free-form messages outside the 24-hour window. WhatsApp requires an approved message template there. The stub does not send templates: such a send is refused by WhatsApp and recorded as failed.
- Marketing templates need the person's opt-in to WhatsApp specifically. The gate already needs a consent record for the channel; keep the wording that says WhatsApp.
- Inbound WhatsApp (receiving customers' messages via a webhook) is **not built**. Today the transport is send-only.

## What is in the code

- `src/channels/whatsapp.ts`: a transport using the Cloud API shape (`POST graph.facebook.com/{version}/{phone-number-id}/messages`, Bearer token, `messaging_product: "whatsapp"`). Tested with a fake `fetch`; never called against the real API in this repo.
- It is only created if `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN` are set, **and** the business turns on `gate.channels.whatsapp.enabled` in `business.json` (off in the default policy and in the example).
- It sits behind the send gate like every channel: kill switch, suppression, recipient binding, consent, caps, approval. A test checks nothing else can reach it.
- If you turn it on, lower `gate.serviceWindowDays` to 1: the gate's default "recent inbound" window is 7 days, longer than WhatsApp's 24 hours.

## Sources

- Meta, WhatsApp Business Platform terms (the "last updated 23 September 2026" page; automation allowed in the 24-hour window with a route to a human): https://whatsappbusiness.com/policy/
- Meta's Business Solution Terms: https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform (page did not render for our fetcher; read the AI-provider clause there)
- TechCrunch, 18 Oct 2025, WhatsApp changes its terms to bar general-purpose chatbots: https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/
- TechCrunch, 24 Dec 2025, Italy tells Meta to suspend the ban: https://techcrunch.com/2025/12/24/italy-tells-meta-to-suspend-its-policy-that-bans-rival-ai-chatbots-from-whatsapp/
- The Register, 4 Dec 2025, EU probe: https://www.theregister.com/2025/12/04/eu_probes_meta_whatsapp_ai/
- European Commission press release IP/26/1276 (interim measures, 9 June 2026): https://europa.eu/newsroom/ecpc-failover/pdf/ip-26-1276_en.pdf (not read directly; details via Irish Times and Concurrences coverage, June 2026)
