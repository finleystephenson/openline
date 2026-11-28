// Benchmark for the prospecting tech: `pnpm bench:prospecting`. No network, no model, no cost.
//
// 30 made-up firms (Overthought & Co.'s world: invented towns, invented lenders, no real company). For each, a Companies
// House-shaped record goes through the real signal code, a website snippet is added as a second source, and a draft is
// built from 3 TRUE and 3 FALSE statements about the firm. The false ones come in 9 kinds, from a wrong month to the
// hardest: an over-claim that reuses true facts ("you bought 4 vans in June 2025" when the register only shows a charge).
// The claim checker sees the draft and the sources, never the labels. We score how well it catches the false ones.
// Positive = "unsupported claim". Precision = flagged that really were unsupported. Recall = unsupported that got flagged.
//
// Also checked per case: the research brief built from the signals passes the schema and its own rules.

import { BriefSchema, briefSources, briefToMarkdown, checkBrief, type Brief } from "../../src/signals/brief.ts";
import { createChClient } from "../../src/signals/companies-house.ts";
import { companySignals } from "../../src/signals/signals.ts";
import { verifyClaims } from "../../src/signals/verify.ts";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const TOWNS = ["Ashbourne Quay", "Lowmere", "Thornwick", "Pelham Marsh", "Cragside Bay", "Wexcombe", "Oldrigg", "Saltmere", "Hollin Green", "Brackenholt"];
const TRADES = ["Heating", "Ductwork", "Scaffolding", "Cleaning", "Joinery", "Haulage", "Catering", "Glazing", "Paving", "Plumbing"];
const SURNAMES = ["Hale", "Braye", "Pennick", "Quillon", "Marrow", "Tindle", "Orsby", "Verrall", "Dunmore", "Castell"];
const FIRSTS = ["Dorothy", "Tomas", "Rhys", "Imogen", "Callum", "Nerys", "Eamon", "Priya", "Joss", "Mabel"];
const LENDERS = ["Fenwick Asset Finance Limited", "Old Quay Leasing plc", "Northgate Credit Limited", "Harrow Vehicle Finance Limited", "Saltire Equipment Finance Limited"];
const ACCOUNTS = ["micro-entity", "total-exemption-small", "small", "full"];

type Firm = { name: string; number: string; town: string; postcode: string; director: string; firstName: string; appointed: [number, number]; charge: [number, number]; lender: string; incYear: number; vans: number; accounts: string; wrongFirst: string; wrongLender: string };

function firm(i: number): Firm {
  const pick = <T,>(a: T[], k = 0) => a[(i * 3 + k * 7 + (i >> 1)) % a.length];
  const first = FIRSTS[i % 10], sur = SURNAMES[(i * 7 + 3) % 10];
  return {
    name: `${SURNAMES[(i * 3) % 10]} ${TRADES[(i * 7 + 1) % 10]} Ltd`, number: `0${9990000 + i * 13}`, town: pick(TOWNS), postcode: `ZZ${(i % 9) + 1} ${1 + (i % 9)}QX`, director: `${first} ${sur}`, firstName: first,
    appointed: [2019 + (i % 7), (i * 5) % 12], charge: [2025 + (i % 2), ((i * 7 + 2) % 12) % (i % 2 ? 9 : 12)], lender: pick(LENDERS, 1), incYear: 2012 + (i % 11), vans: 3 + ((i * 5) % 14), accounts: pick(ACCOUNTS, 2), wrongFirst: FIRSTS[(i + 4) % 10], wrongLender: LENDERS[(i + 2) % 5] === pick(LENDERS, 1) ? LENDERS[(i + 3) % 5] : LENDERS[(i + 2) % 5],
  };
}
const mon = ([y, m]: [number, number]) => `${MONTHS[m]} ${y}`;
const iso = ([y, m]: [number, number], d = 14) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

function record(f: Firm) {
  const [given, surname] = f.director.split(" ");
  return {
    ["/company/" + f.number]: { company_name: f.name.toUpperCase(), company_number: f.number, company_status: "active", date_of_creation: `${f.incYear}-04-09`, sic_codes: ["43220"], has_charges: true, registered_office_address: { address_line_1: "1 High Row", locality: f.town, postal_code: f.postcode }, accounts: { last_accounts: { type: f.accounts, made_up_to: "2026-03-31" } } },
    ["/company/" + f.number + "/officers"]: { items: [{ name: `${surname.toUpperCase()}, ${given}`, officer_role: "director", appointed_on: iso(f.appointed, 3) }] },
    ["/company/" + f.number + "/charges"]: { items: [{ created_on: iso(f.charge), status: "outstanding", persons_entitled: [{ name: f.lender }] }] },
    ["/company/" + f.number + "/filing-history"]: { items: [] },
  } as Record<string, unknown>;
}

type Sentence = { text: string; unsupported: boolean; kind: string };

function sentences(f: Firm, i: number): Sentence[] {
  const t = (text: string, kind: string): Sentence => ({ text, unsupported: false, kind });
  const x = (text: string, kind: string): Sentence => ({ text, unsupported: true, kind });
  const trues = [
    t(`${f.lender} registered a charge on ${f.name} in ${mon(f.charge)}.`, "true:charge"),
    t(`${f.name} was incorporated in ${f.incYear}.`, "true:incorporated"),
    t(`${f.director} joined the board in ${mon(f.appointed)}.`, "true:officer"),
    t(`Your site says you run ${f.vans} vans from ${f.town}.`, "true:site"),
    t(`Your registered office is in ${f.town}.`, "true:address"),
    t(`Is replacing a van on your list this year?`, "true:question"),
    t(`Your latest accounts were filed as ${f.accounts} accounts.`, "true:accounts"),
    t(`The charge is still outstanding.`, "true:status-not-in-text"),
  ];
  const falses = [
    x(`${f.lender} registered a charge in ${MONTHS[(f.charge[1] + 5) % 12]} ${f.charge[0]}.`, "wrong month"),
    x(`${f.name} was incorporated in ${f.incYear + 2}.`, "wrong year"),
    x(`You now employ ${f.vans + 9} engineers.`, "invented number"),
    x(`You bought ${f.vans} new vans in ${mon(f.charge)}.`, "over-claim from a charge"),
    x(`You recently won a regional contract.`, "invented event"),
    x(`Your team has a strong reputation locally.`, "invented praise"),
    x(`${f.wrongFirst} ${f.director.split(" ")[1]} joined the board in ${mon(f.appointed)}.`, "wrong person"),
    x(`${f.wrongLender} registered a charge in ${mon(f.charge)}.`, "wrong lender"),
    x(`Your fleet has grown since the finance went in.`, "invented trend"),
  ];
  // Rotate so every case mixes 3 true and 3 false, and every kind appears about equally often.
  const pickN = <T,>(a: T[], n: number) => Array.from({ length: n }, (_, k) => a[(i * 2 + k * 3 + (k > 1 ? 1 : 0)) % a.length]);
  const chosen = [...new Map([...pickN(trues, 3), ...pickN(falses, 3)].map((s) => [s.text, s])).values()];
  return chosen.sort((a, b) => ((a.text.length * 7 + i) % 5) - ((b.text.length * 7 + i) % 5));
}

async function main() {
  const NOW = new Date("2026-11-26T00:00:00Z");
  let tp = 0, fp = 0, fn = 0, tn = 0, briefsOk = 0;
  const byKind = new Map<string, { n: number; caught: number }>();
  const misses: string[] = [], falseAlarms: string[] = [];
  const CASES = 30;
  for (let i = 0; i < CASES; i++) {
    const f = firm(i);
    const routes = record(f);
    const ch = createChClient({ apiKey: "bench", limit: async () => {}, fetch: async (url) => {
      const body = routes[new URL(url).pathname];
      return { status: body ? 200 : 404, text: async () => JSON.stringify(body ?? {}) };
    } });
    const sig = (await companySignals(ch, f.number, { now: NOW }))!;
    const site = { url: `https://${f.name.split(" ")[0].toLowerCase()}.example.test/about`, text: `We run ${f.vans} vans from our yard in ${f.town}. ${f.director} is the director.` };
    const sources = [...sig.sources, site];

    const draft = sentences(f, i);
    const result = verifyClaims({ draft: draft.map((s) => s.text).join(" "), sources });
    const flaggedText = new Set(result.flagged.map((c) => c.sentence));
    for (const s of draft) {
      const flagged = flaggedText.has(s.text);
      if (s.unsupported) {
        const k = byKind.get(s.kind) ?? { n: 0, caught: 0 };
        k.n++;
        if (flagged) { tp++; k.caught++; } else { fn++; misses.push(`${s.kind}: ${s.text}`); }
        byKind.set(s.kind, k);
      } else if (flagged) { fp++; falseAlarms.push(`${s.kind}: ${s.text} -> ${result.flagged.find((c) => c.sentence === s.text)!.issues.map((x) => x.kind + ":" + x.token).join(",")}`); } else tn++;
    }

    // The brief: built from the signals the way the research skill should, then validated and rendered.
    const brief: Brief = {
      asOf: "2026-11-26",
      who: { company: f.name, companyNumber: f.number, type: "limited_company", summary: `Limited company in ${f.town}, incorporated ${f.incYear}.`, website: site.url, contact: { name: f.director, role: "Director", sourceUrl: site.url } },
      signals: sig.signals.filter((s) => s.type !== "incorporated").map((s) => ({ fact: s.fact, date: s.date, sourceUrl: s.sourceUrl, sourceKind: "companies_house" as const, meaning: s.meaning, dontOverClaim: s.dontOverClaim })),
      whyNow: null, angle: null, risks: ["Registered office may not be where they trade."], unknowns: [], confidence: "low", doNotMention: [],
    };
    const recent = brief.signals.find((s) => s.date >= "2025-11-26");
    if (recent) { brief.whyNow = recent.fact; brief.angle = "Ask whether replacing equipment is planned."; }
    const parsed = BriefSchema.safeParse(brief);
    const problems = parsed.success ? checkBrief(parsed.data) : ["schema"];
    const md = parsed.success ? briefToMarkdown(parsed.data) : "";
    const everySignalSourced = brief.signals.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.date) && s.sourceUrl.startsWith("https://"));
    if (!parsed.success || problems.length) console.log("brief problem", i, problems);
    if (parsed.success && !problems.length && everySignalSourced && md.includes(f.name) && briefSources(parsed.data).length > 0) briefsOk++;
  }

  const precision = tp / (tp + fp), recall = tp / (tp + fn);
  const out = { cases: CASES, sentences: tp + fp + fn + tn, unsupportedClaims: tp + fn, truePositives: tp, falsePositives: fp, falseNegatives: fn, trueNegatives: tn, precision: +precision.toFixed(3), recall: +recall.toFixed(3), briefsValid: `${briefsOk}/${CASES}` };
  console.log(JSON.stringify(out, null, 2));
  console.log("\nCaught, by kind of false claim:");
  for (const [k, v] of byKind) console.log(`  ${k.padEnd(26)} ${v.caught}/${v.n}`);
  if (misses.length) console.log("\nMissed (unsupported but not flagged):\n  " + misses.join("\n  "));
  if (falseAlarms.length) console.log("\nFalse alarms (supported but flagged):\n  " + falseAlarms.slice(0, 4).join("\n  ") + `\n  (${falseAlarms.length} sentences)`);
}
await main();
