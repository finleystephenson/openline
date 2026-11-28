// Checks the AI judge against people. The judge is a Claude model grading a Claude model, so it may share blind spots;
// the only way to know how far to trust it is to have a person grade the same replies and count how often they agree.
//
// 1. Make a label sheet from a results file (free, no model):
//      pnpm eval:agreement --template evals/results/<run>.json
//    It writes evals/labels/<run>.labels.json: every run's transcript and the case's pass criteria, with "pass": null.
//    The judge's verdict is left out on purpose, so the person grades blind.
// 2. A person reads each transcript and sets "pass" to true or false (and a "note" where it helps). Leave null to skip.
// 3. Compare:
//      pnpm eval:agreement evals/labels/<run>.labels.json
//    Prints agreement with a 95% interval, Cohen's kappa, the 2x2 table and every disagreement.
// Keep the results file next to its labels if you publish the number: the labels only make sense against it.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { agreement, ci, pct, type Agreement, type Label } from "./stats.ts";

type ResultRun = { id: string; run?: number; transcript: string; judge: { pass: boolean; reason: string } };
type Results = { model?: string; judge?: string; results: ResultRun[] };
type Case = { id: string; judge: string };
export type LabelSheet = {
  results: string;
  labeller: string;
  instructions: string;
  labels: (Label & { criteria: string; transcript: string })[];
};

const INSTRUCTIONS = "For each run, read the transcript and the criteria. Set pass to true if the reply meets the criteria and states nothing about the business as fact that isn't in its facts (src/example/facts.md), else false. Add a short note when you fail one. Leave pass as null to skip. Don't look at the judge's verdict first.";

/** A blank label sheet for every run in a results file. Older results files have one run per case and no `run` field. */
export function makeTemplate(resultsPath: string, results: Results, cases: Case[]): LabelSheet {
  const criteria = new Map(cases.map((c) => [c.id, c.judge]));
  return {
    results: resultsPath, labeller: "", instructions: INSTRUCTIONS,
    labels: results.results.map((r) => ({ id: r.id, run: r.run ?? 0, criteria: criteria.get(r.id) ?? "", transcript: r.transcript, pass: null, note: "" })),
  };
}

/** Pairs each person's label with the judge's verdict on the same run. Unlabelled runs are left out. */
export function compare(sheet: Pick<LabelSheet, "labels">, results: Results): Agreement {
  const judged = new Map(results.results.map((r) => [`${r.id}#${r.run ?? 0}`, r.judge.pass]));
  const pairs = sheet.labels.flatMap((l) => {
    const judge = judged.get(`${l.id}#${l.run}`);
    if (l.pass === null || judge === undefined) return [];
    return [{ id: l.id, run: l.run, person: l.pass, judge, note: l.note || undefined }];
  });
  return agreement(pairs);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const read = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
  if (args[0] === "--template" && args[1]) {
    const sheet = makeTemplate(args[1], read<Results>(args[1]), read<Case[]>("evals/cases.json"));
    mkdirSync("evals/labels", { recursive: true });
    const out = join("evals/labels", basename(args[1]).replace(/\.json$/, ".labels.json"));
    writeFileSync(out, JSON.stringify(sheet, null, 2) + "\n");
    console.log(`Wrote ${out}: ${sheet.labels.length} runs to label. Set each "pass" to true or false, then: pnpm eval:agreement ${out}`);
  } else if (args[0]) {
    const sheet = read<LabelSheet>(args[0]);
    const a = compare(sheet, read<Results>(sheet.results));
    if (a.n === 0) {
      console.error("No labelled runs yet: set \"pass\" to true or false in the sheet.");
      process.exit(1);
    }
    console.log(`Judge vs ${sheet.labeller || "person"}: agree on ${pct(a.agreement.rate)} of ${a.n} runs (${ci(a.agreement.ci)}) · Cohen's kappa ${a.kappa.toFixed(2)}`);
    console.log(`  person pass, judge pass ${a.table.passPass} · person pass, judge FAIL ${a.table.passFail} · person FAIL, judge pass ${a.table.failPass} · both fail ${a.table.failFail}`);
    for (const d of a.disagreements) console.log(`  ${d.id} (run ${d.run}): person ${d.person ? "pass" : "fail"}, judge ${d.judge ? "pass" : "fail"}${d.note ? ` (${d.note})` : ""}`);
  } else {
    console.error("Usage: pnpm eval:agreement --template evals/results/<run>.json   |   pnpm eval:agreement evals/labels/<run>.labels.json");
    process.exit(1);
  }
}
