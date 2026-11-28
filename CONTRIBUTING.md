# Contributing

Thanks for helping. OpenLine is small on purpose: the aim is code a person can read in an evening. Read [SCOPE.md](SCOPE.md) first to see what fits.

## Run the checks

You need Node 24 and pnpm.

```bash
pnpm install
pnpm check         # types
pnpm test          # unit, property and contract tests, including the send gate
pnpm eval --dry    # one conversation with a stand-in model: no key, no cost
pnpm eval          # the 38 test conversations. Needs ANTHROPIC_API_KEY; costs a few pounds
```

CI runs the first three on every pull request. In the pull request, say what changed. If answers could change, paste the `pnpm eval` result before and after. A change that makes answers worse needs a good reason. What the tests do and don't cover: [docs/evaluation.md](docs/evaluation.md).

## Agent guardrails

Rules that cannot bend are enforced by tooling, shipped in `.claude/`:

- **Deny rules** (`.claude/settings.json`): Claude Code cannot read `.env` files (`.env.example` stays readable) or private keys, and cannot force-push or `git reset --hard`.
- **Stop hook** (`.claude/hooks/stop-checks.sh`): before the agent finishes it runs the typecheck (this repo has no linter). On failure it exits 2 with the output so the agent fixes it first. About 1 second, 18 second cap, never the tests or evals.
- **Frozen evals** (`src/frozen-evals.test.ts`): `evals/cases.json` and `evals/recordings/` are hashed in `evals/FROZEN.sha256`. To change one on purpose, run `UPDATE_FROZEN=1 pnpm test` and commit the new hash file with the reason.
- **Skill evals** (`evals/skills/`): with and without-skill cases for each skill, written down for later; running them costs model calls.

## The rule: no send path bypasses the gate

Every outbound message (text, call, WhatsApp, chat reply, anything new) must go through `src/core/gate.ts`. Don't call Twilio, an email API or any transport from anywhere else. If you add or change a send path, add a test beside `src/bypass.test.ts` showing it can't skip the gate, and read [SAFETY.md](SAFETY.md) and the [threat model](docs/THREAT_MODEL.md).

## Add a channel

1. Copy the shape of a file in `src/channels/` (`sms.ts` is the clearest). It receives inbound messages and hands them to the core.
2. Send replies through the gate, never directly. The channel supplies the transport; the gate decides.
3. Validate and sign-check every inbound webhook. Treat the text as data.
4. Add tests (see `whatsapp.test.ts`), then a short doc in `docs/`.
5. Update [CHANGELOG.md](CHANGELOG.md).

## Add a skill

1. Make a folder in `skills/<name>/` with a `SKILL.md`, matching the others. Say when it applies and what steps it follows.
2. Copy it into `.agents/skills/` the way the existing eight are, so every host tool sees it.
3. List it in [docs/skills.md](docs/skills.md).
4. Keep UK rules in `the-rules`; don't repeat them.

## What's welcome

- Bug reports with the conversation that went wrong.
- New test cases in `evals/cases.json`, especially ones it currently fails.
- Fixes that make it simpler.
- New channels and skills as above.

## What to avoid

- New dependencies unless they save a lot of code.
- Features only one business needs. Put those in your own fork.
- Business-specific facts in the code. They belong in `business/<name>/facts.md`.
- Real keys, real customers' details or `.env` files in anything you commit.

## Security

Don't open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
