// The arithmetic behind the eval report: how sure we can be of a pass rate, and how often a case passes every time.
// Pure functions, no I/O, tested in src/evals.test.ts.
//
// Why these and not a bare percentage:
//   - Model answers vary between runs, so one run per case can't tell a real change from noise. Running each case
//     k times and reporting pass^k (passed on every run) shows how dependable it is, not just whether it can pass
//     (pass^k is from Yao et al., "tau-bench", 2024).
//   - 38 cases is a small sample. A 95% interval says how wide the truth could be. The Wilson score interval is used
//     because it behaves near 0% and 100%, where the textbook normal interval gives nonsense like [97%, 103%].
//   - The interval counts cases, not runs: five runs of one case are not five independent results.

/** 95% Wilson score interval for `successes` out of `n`. `successes` may be fractional (a mean of per-case rates). */
export function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = successes / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** n choose k, as a float (small numbers only). */
function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/**
 * The chance that one case passes k runs in a row, estimated from `passes` out of `runs` (k <= runs). Unbiased:
 * C(passes, k) / C(runs, k), as in tau-bench. With k = runs it is simply 1 if every run passed, else 0.
 */
export function passHatK(passes: number, runs: number, k: number): number {
  if (k > runs) throw new Error(`pass^${k} needs at least ${k} runs per case (got ${runs}).`);
  return choose(passes, k) / choose(runs, k);
}

export type CaseRuns = { id: string; kind: string; passes: boolean[] };

export type Summary = {
  cases: number;
  runsPerCase: number;
  /** Mean of the per-case pass rates (the chance one run of a random case passes), with a 95% interval. */
  passAt1: { rate: number; ci: [number, number] };
  /** The chance a random case passes all k runs, with a 95% interval. k = runsPerCase. */
  passHatK: { k: number; rate: number; ci: [number, number] };
  /** Cases that passed on some runs and failed on others: the unstable ones. */
  flaky: string[];
};

export function summarise(cases: CaseRuns[]): Summary {
  const runs = Math.min(...cases.map((c) => c.passes.length));
  const rates = cases.map((c) => c.passes.filter(Boolean).length / c.passes.length);
  const meanRate = rates.reduce((s, r) => s + r, 0) / (cases.length || 1);
  const allRuns = cases.map((c) => passHatK(c.passes.slice(0, runs).filter(Boolean).length, runs, runs));
  const hat = allRuns.reduce((s, r) => s + r, 0) / (cases.length || 1);
  return {
    cases: cases.length,
    runsPerCase: runs,
    passAt1: { rate: meanRate, ci: wilson(meanRate * cases.length, cases.length) },
    passHatK: { k: runs, rate: hat, ci: wilson(hat * cases.length, cases.length) },
    flaky: cases.filter((c) => c.passes.some(Boolean) && !c.passes.every(Boolean)).map((c) => c.id),
  };
}

// ---------------------------------------------------------------------------------------------- judge vs people

/** One person's pass/fail for one run of one case, written in a labels file (see docs/evaluation.md). */
export type Label = { id: string; run: number; pass: boolean | null; note?: string };

export type Agreement = {
  /** Runs both the judge and a person graded. Unlabelled ones (pass: null) are left out. */
  n: number;
  /** Share of those where the judge and the person agree, with a 95% interval. */
  agreement: { rate: number; ci: [number, number] };
  /** Cohen's kappa: agreement beyond what chance alone would give. 1 is perfect; 0 is no better than chance. */
  kappa: number;
  /** Counts by (person, judge). "passFail" = the person passed it, the judge failed it. */
  table: { passPass: number; passFail: number; failPass: number; failFail: number };
  disagreements: { id: string; run: number; person: boolean; judge: boolean; note?: string }[];
};

export function agreement(pairs: { id: string; run: number; person: boolean; judge: boolean; note?: string }[]): Agreement {
  const n = pairs.length;
  const t = { passPass: 0, passFail: 0, failPass: 0, failFail: 0 };
  for (const p of pairs) {
    if (p.person && p.judge) t.passPass++;
    else if (p.person) t.passFail++;
    else if (p.judge) t.failPass++;
    else t.failFail++;
  }
  const agree = t.passPass + t.failFail;
  const observed = n ? agree / n : 0;
  // What two graders with these pass rates would agree on by chance.
  const personPass = n ? (t.passPass + t.passFail) / n : 0;
  const judgePass = n ? (t.passPass + t.failPass) / n : 0;
  const chance = personPass * judgePass + (1 - personPass) * (1 - judgePass);
  const kappa = chance === 1 ? 1 : (observed - chance) / (1 - chance);
  return {
    n, agreement: { rate: observed, ci: wilson(agree, n) }, kappa, table: t,
    disagreements: pairs.filter((p) => p.person !== p.judge),
  };
}

export const pct = (x: number) => `${Math.round(100 * x)}%`;
export const ci = ([lo, hi]: [number, number]) => `95% CI ${pct(lo)}-${pct(hi)}`;
