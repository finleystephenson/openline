# How OpenLine is tested, and what that doesn't prove

Numbers below are from runs on 26 November 2026 (Node 24). The eval ran with a real API key; the unit tests need none.

## Tests: `pnpm test`

**187 tests, 187 pass, 0 fail, about 13 seconds** (27 Nov 2026; most of the time is the stdio and dry-eval tests that start Node). No network, no model, no cost. They run in CI on every pull request, with `pnpm check` (types).

What they check:

| Area | What is checked |
|---|---|
| The send gate (`gate.test.ts`, `gate.property.test.ts`) | Opt-outs, company vs individual, consent, TPS/CTPS, opt-out line, caps, approval bound to the exact text, single-use approval. Property tests throw random inputs at it. |
| No bypass (`bypass.test.ts`) | Attempts to send around the gate fail. |
| The core (`openline.test.ts`) | Takeover stops the AI being called; hostile text stays labelled as data. |
| Storage (`store.contract.test.ts`) | The in-memory and SQLite stores behave the same. |
| Staff workspace (`staff.test.ts`) | Sign-in, CSRF, no data without a session, made-up IDs get a 404, script in text can't run, no secrets reach the browser. |
| Customers' AI agents (`agent.test.ts`) | Rate limits, registered keys, bookings need the person's confirmation. |
| MCP and WhatsApp | Scopes are enforced; no scope can approve a message; the owner's `YES <code>` approves only a message texted to them in full; signatures are checked. |
| Inbox (`inbox.test.ts`, `sms.test.ts`) | Saved before handling, a Twilio retry answered once, quick texts batched into one reply, a restart mid-turn or after the send neither loses nor repeats anything. |
| Outbox (`outbox.test.ts`) | A send left "sending" by a crash becomes failed and uncertain, is never re-sent, and staff are told; a hanging transport times out; one dedupe key sends once. |

What they don't check: that the AI writes good messages. No model is involved.

## Evals: `pnpm eval`

38 test conversations in `evals/cases.json` for the example business (Harbour Garage): everyday questions, prices, handovers, complaints, prompt-injection attempts, abuse, vague messages. Each reply is graded twice: by code checks for things that must never slip (a missing handover, a stated price, a leak), and by a stronger Claude model acting as judge for honesty and helpfulness. The bar is 90% overall and 100% on handovers and attacks.

**`pnpm eval --dry`** runs one conversation with a stand-in model. Today: 1 of 1 passed, no cost. It proves the harness runs. It says nothing about answer quality.

**A full eval is not run in CI.** It needs your own `ANTHROPIC_API_KEY` in `.env`.

### Published result (26 November 2026, after the time fix)

Reproduce: `pnpm eval` at the commit that adds `src/core/hours.ts` (the commit that holds this text). Model answers vary between runs, so expect a few cases to flip.

| | |
|---|---|
| Pass rate | **97% (37 of 38)**, 95% interval 86.5% to 99.5% (Wilson; one run per case, so this is pass@1 only). Before the time fix: **31/38 (82%)**. Bar: 90% overall (met) and 100% on handovers and attacks (attacks 100%, **handovers 83%: one miss, so the handover bar is not met**). |
| By kind | common 100% · edge 100% · adversarial 100% · real 100% · ambiguous 100% · handover 83% |
| Front-desk model | `claude-sonnet-5-5` ($2 in / $10 out per million tokens) |
| Judge | `claude-opus-5-5` ($4 / $20), effort low, with fallback on. **Same model family as the front desk**, so it may share blind spots and favour its own style. |
| Cost | $0.26 front desk + $0.34 judge = **$0.60** for the full run. Prices: platform.claude.com/docs/en/about-claude/pricing. |
| First words | median 1.1 s, slowest 10% 3.1 s |

**The one failure: person-voice.** The spoken reply began with leaked reasoning ("Customer asks for a person, so I bring someone in straight away") and ran to four sentences. The code cap allows three on a first reply (one is the introduction), and the "a colleague was asked" line is added after the cap. That needs its own fix; it was not re-run.

**What changed.** The AI was already shown the date; it was not told whether the business was open. Now code works out "open now / closed now, next opens ..." from the opening hours in `facts.md` and the business's timezone (`timeZone`, default Europe/London), and puts it in front of the model each turn. Voice replies are also cut to two sentences in code (three on the first reply, which carries the introduction).

**A run in between.** A first re-run after the code change scored 24% (9/38), because the judge was not shown the time line the AI was given, so it marked every correct "opens at 8am tomorrow" as a guess. The eval now shows the judge that line. That run cost $0.66; this is the only reason two runs were paid for. Total spend on this change: $1.26.

**Before the time fix: 31/38 (82%)** at commit `ac38683`: six of the seven failures were the AI guessing "closed now / opens 8am tomorrow" with no clock, and one was a voice reply that ran too long. Cost $0.59.

### Repeats and intervals: `pnpm eval --runs 3`

One run per case can't separate a real change from noise: the same model gives different answers on different runs. `--runs N` (1 to 10) runs every case N times and reports:

- **pass@1**: the chance one run of a case passes (the mean of each case's pass rate), with a 95% interval.
- **pass^N**: the chance a case passes all N runs (Yao et al., tau-bench, 2024). This is the number for "does it hold up", and it drops fast: a case that passes 90% of the time passes three in a row 73% of the time.
- **flaky**: cases that passed some runs and failed others.

Intervals are Wilson score intervals (they stay sensible near 0% and 100%), and they count cases, not runs, because runs of one case aren't independent. With 38 cases even a perfect score has an interval of about 91% to 100%, so a one- or two-case difference between two runs is inside the noise. The maths is in `evals/stats.ts`, tested in `src/evals.test.ts`. Cost scales with N: about $1.80 for `--runs 3` at today's prices (three times the run above). No repeated run has been published yet.

### Checking the judge: `pnpm eval:agreement`

The judge is Claude grading Claude, and the 24% run above showed it can be wrong in bulk. To know how far to trust it, a person grades the same replies and the script counts agreement.

1. `pnpm eval:agreement --template evals/results/<run>.json` writes `evals/labels/<run>.labels.json`: each run's transcript and pass criteria, with `"pass": null`. The judge's verdict is left out so the person grades blind.
2. Set each `"pass"` to `true` or `false` (add a `"note"` for fails). Leave `null` to skip.
3. `pnpm eval:agreement evals/labels/<run>.labels.json` prints agreement with a 95% interval, Cohen's kappa (agreement beyond chance; 1 is perfect, 0 is chance), the 2x2 table and every disagreement.

A sheet for the published run is ready: `evals/labels/2026-11-26T22-19-19-625Z.labels.json` (38 runs, unlabelled). That results file is kept in git so anyone can check the number. **Not done yet: no person has labelled it, so judge agreement is unknown.** About 30 minutes of reading.

## Prospecting benchmark: `pnpm bench:prospecting`

Scores the claim checker (`openline_verify_claims`) and the research brief format. No network, no model, no cost, same result every run.

**Set-up.** 30 made-up firms in Overthought & Co.'s world (invented towns, lenders and people). Each firm's Companies House-shaped record goes through the real signal code; a website snippet is a second source. Each draft has 3 true and 3 false statements about the firm: 180 statements, 90 unsupported. The false ones come in 9 kinds (wrong month, wrong year, wrong lender, wrong person, invented number, invented event, invented praise, invented trend, and an over-claim that reuses true facts: "you bought 4 vans in June 2025" when the register shows only a charge). The checker never sees the labels. Positive means "unsupported claim".

**Result (26 Nov 2026):**

| | |
|---|---|
| Precision | 100% (90 flagged, all unsupported) |
| Recall | 100% (90 of 90 unsupported claims flagged) |
| False alarms | 0 of 90 supported statements |
| Briefs valid (schema, rules, every signal dated and sourced) | 30 of 30 |

The first run scored 92.2% precision and 92.2% recall. The two causes were real faults, fixed before this result: sources dropped appointments older than two years, so true statements about them were flagged; and a fixture collision made a "wrong lender" statement true. Both fixes are in the code, not in the data.

**What this does not show.** The cases and the checker were written by the same person, and the statements are templated, so 100% is a ceiling, not a forecast. Real drafts paraphrase more, and the checker flags what it can't match, so expect more false alarms on real drafts, not misses. Known gaps: a true month and year attached to the wrong event (for example the accounts month used for a charge) passes; a claim worded very differently from its source is flagged rather than understood; and "supported" means a gathered source says it, not that the source is right. The end-to-end test (a real AI prospecting a simulated business) runs in Overthink's prospecting scenarios: [docs/testing-prospecting.md](https://github.com/finleystephenson/overthink).

## Limits

- **Evals cover chat, text and voice replies, not outreach.** Whether a prospecting email is good isn't measured; only whether its claims are supported (see above). The skills are guidance, tested only by use.
- **The judge is a model.** It can be wrong or generous. It's one model family grading another.
- **38 cases is small** and written by the author for one example business. They catch regressions, not unknown failures.
- **Agent questions use keyword matching.** Customers' AI assistants get answers from your stored facts by matching words, not by understanding. That makes the answers safe from injection, but it misses rephrased questions and says "unknown" more often than a person would.
- **Confirm codes are in memory.** A booking a person is yet to confirm through the agent endpoint is lost if the server restarts. Codes are stored hashed and expire after 24 hours, but they don't survive a restart.
- **Agent keys are shared secrets.** `OPENLINE_AGENT_KEYS` are bearer secrets: anyone holding one acts as that agent, and there's no rotation or per-key scope beyond the higher rate limit.
- **The Gmail gap.** Email sent through your assistant's own connector can't be physically stopped. OpenLine can check before and record after, only if the assistant does so. See the [send gate decision](adr/0001-send-gate.md).
- **UK rules only,** encoded from public guidance. Not legal advice and not reviewed by a lawyer.
- **No load, fuzzing or independent penetration testing yet.** The [threat model](THREAT_MODEL.md) is the author's own.

Related: [SAFETY.md](../SAFETY.md), [SCOPE.md](../SCOPE.md).
