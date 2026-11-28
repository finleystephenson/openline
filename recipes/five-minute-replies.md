# Answering every enquiry within five minutes

Why: a March 2026 study of 114 B2B firms (Workato) found none replied to a demo request within 5 minutes and the average was over 14 hours. Vendor data and a small sample, so measure your own.

## What you need
- The OpenLine connector running (self-hosted or hosted by you), connected to your AI. It receives calls, texts, WhatsApp and web chat, and holds the approval queue. A chat window alone cannot wake itself up.
- The connected email and calendar tools.
- `openline/business.md` with real prices, opening hours, areas covered and what to hand over.

## Steps
1. Run `openline-setup`. When asked for limits, be specific: "quote up to £500 from the price list; anything bigger goes to me".
2. Point your enquiry sources at OpenLine: website form to the connector, a forwarding address for the shared inbox, the business phone number and, if you use it, WhatsApp. Check Meta's terms for AI on WhatsApp first; business-specific assistants are allowed, general-purpose bots are not.
3. Choose the mode per channel: auto-reply for standard questions, approval queue for anything with a price or a promise. Write it in business.md as "send on its own for: ...".
4. Test it: send yourself 5 enquiries, including an angry one and one asking for something not on your list. The angry one and the unknown one must hand over to you.
5. Alerts: urgent hand-overs reach your phone as a text.
6. After 2 weeks, run `learn`: median minutes from `received_at` to `answered_at`, and how many became bookings. Your own number is the proof.
