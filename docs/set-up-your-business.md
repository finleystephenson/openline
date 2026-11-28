# Set it up for your business

OpenLine answers for whichever business folder `BUSINESS_DIR` points at. The example is `src/example/` (a made-up garage). Yours is a copy of it with your details.

## 1. Copy the folder

```bash
mkdir -p business/your-business
cp src/example/business.example.json business/your-business/business.json
cp src/example/facts.example.md business/your-business/facts.md
```

Then in `.env`:

```
BUSINESS_DIR=business/your-business
```

## 2. Fill in `business.json`

```json
{
  "name": "Smith Plumbing",
  "ownerName": "Sam",
  "bookingUrl": "https://cal.com/your-link",
  "website": "https://smithplumbing.co.uk",
  "limits": {
    "messagesPerConversation": 20,
    "conversationsPerPersonPerDay": 3,
    "maxCallSeconds": 180,
    "dailySpendGbp": 3
  }
}
```

- **ownerName** is who it hands over to ("Sam will reply as soon as he can").
- **bookingUrl** is the link it sends when someone wants a call or appointment. Any booking page works.
- **limits** stop one person, or a bot, running up a bill. Raise them once you trust it.

## 3. Write `facts.md`

This is the most important step. **It's the only place your business facts come from.** If something isn't in this file, the assistant says it doesn't know and offers a person, rather than guessing.

Write it the way you'd brief a new receptionist on their first day. What works well:

- **What you do, in one line and in a paragraph.** It uses these to explain you.
- **Common questions with their answers.** Opening hours, areas you cover, what you do and don't do, how booking works.
- **Honest answers to doubts.** "Are you cheaper than X?" "Can you come today?" Say what you'd say.
- **Prices, only if you want them quoted.** If you'd rather talk price on the phone, say so, and add it to "Never say".
- **A "Never say" list.** Things it must not promise or mention.

Keep sentences plain and factual. Look at `src/example/facts.example.md` for an example.

## 4. Check it before customers do

```bash
pnpm start            # chat with it at http://localhost:8787
```

Ask it what your customers ask. When an answer is wrong or thin, the fix is nearly always a line in `facts.md`.

Then write your own test cases in `evals/cases.json` (copy the shape of the Harbour Garage ones) and run `pnpm eval`. It replays every conversation and tells you which answers broke a rule. Run it again after every change to `facts.md`.

## 5. Add text and phone

See [Text and phone with Twilio](twilio.md).
