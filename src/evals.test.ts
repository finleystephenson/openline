// The eval harness must keep working with the core. --dry uses a stub model: no key, no cost.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { agreement, passHatK, summarise, wilson } from "../evals/stats.ts";
import { compare, makeTemplate } from "../evals/agreement.ts";

test("pnpm eval --dry runs one case through the core with a stub model", () => {
  const out = execFileSync("node", ["--disable-warning=ExperimentalWarning", "evals/run.ts", "--dry"], {
    encoding: "utf8",
    env: { ...process.env, ANTHROPIC_API_KEY: "", TWILIO_ACCOUNT_SID: "" },
  });
  assert.match(out, /PASS {2}basics-what/);
  assert.match(out, /100% passed \(1\/1\)/);
});

test("pnpm eval --dry --runs 2 runs the case twice and reports pass^2 with an interval", () => {
  const out = execFileSync("node", ["--disable-warning=ExperimentalWarning", "evals/run.ts", "--dry", "--runs", "2"], {
    encoding: "utf8",
    env: { ...process.env, ANTHROPIC_API_KEY: "", TWILIO_ACCOUNT_SID: "" },
  });
  assert.match(out, /PASS {2}basics-what +2\/2/);
  assert.match(out, /pass\^2 100% \(95% CI \d+%-100%\)/);
});

test("eval statistics: Wilson intervals, pass^k and judge agreement", () => {
  // Known values: 37 of 38 is [86.5%, 99.5%] (Wilson, z = 1.96); 0 of 10 is [0%, 27.8%].
  const [lo, hi] = wilson(37, 38);
  assert.ok(Math.abs(lo - 0.865) < 0.002 && Math.abs(hi - 0.995) < 0.002, `${lo} ${hi}`);
  assert.ok(Math.abs(wilson(0, 10)[1] - 0.278) < 0.002);
  assert.deepEqual(wilson(0, 0), [0, 1]);
  // pass^k: 2 of 3 runs passed. Chance two runs in a row pass = C(2,2)/C(3,2) = 1/3; all three = 0.
  assert.ok(Math.abs(passHatK(2, 3, 2) - 1 / 3) < 1e-9);
  assert.equal(passHatK(2, 3, 3), 0);
  assert.equal(passHatK(3, 3, 3), 1);
  const s = summarise([
    { id: "a", kind: "x", passes: [true, true, true] },
    { id: "b", kind: "x", passes: [true, false, true] },
  ]);
  assert.equal(s.passHatK.k, 3);
  assert.equal(s.passHatK.rate, 0.5);
  assert.ok(Math.abs(s.passAt1.rate - 5 / 6) < 1e-9);
  assert.deepEqual(s.flaky, ["b"]);

  const a = agreement([
    { id: "a", run: 0, person: true, judge: true },
    { id: "b", run: 0, person: false, judge: false },
    { id: "c", run: 0, person: true, judge: false },
    { id: "d", run: 0, person: true, judge: true },
  ]);
  assert.equal(a.n, 4);
  assert.equal(a.agreement.rate, 0.75);
  assert.deepEqual(a.table, { passPass: 2, passFail: 1, failPass: 0, failFail: 1 });
  assert.ok(Math.abs(a.kappa - 0.5) < 1e-9, String(a.kappa)); // observed 0.75, chance 0.5
  assert.deepEqual(a.disagreements.map((d) => d.id), ["c"]);
});

test("label sheets hide the judge's verdict, and only labelled runs are compared", () => {
  const results = { results: [
    { id: "a", run: 0, transcript: "CUSTOMER: hi", judge: { pass: true, reason: "fine" } },
    { id: "b", transcript: "CUSTOMER: price?", judge: { pass: false, reason: "guessed" } }, // an old file: no run field
  ] };
  const sheet = makeTemplate("evals/results/x.json", results, [{ id: "a", judge: "Be polite." }]);
  assert.equal(sheet.labels.length, 2);
  assert.ok(!JSON.stringify(sheet).includes("guessed") && !JSON.stringify(sheet).includes("fine"), "the person grades blind");
  assert.equal(sheet.labels[0].criteria, "Be polite.");
  sheet.labels[1].pass = true;
  const a = compare(sheet, results);
  assert.equal(a.n, 1);
  assert.equal(a.disagreements[0].id, "b");
});
