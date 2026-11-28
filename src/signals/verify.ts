// Claim checker: flags every factual claim about the prospect in a draft that no gathered source supports.
//
// Plain code, no model, so it is free, instant and the same every time. It is deliberately CONSERVATIVE: when unsure it
// flags, because a false flag costs the user ten seconds and a false claim to a stranger costs the relationship.
//
// What it checks, per sentence of the draft:
//   1. dates     "June 2023", "2023", "the March filing" must appear (as a date, in any format) in a source
//   2. numbers   digits and number words (two..twenty) must appear in a source
//   3. names     capitalised names (firms, people, places) must appear in a source or the allow list
//   4. assertions  verbs like bought, moved, hired, expanded, and words like turnover, profit, when said about the
//                  prospect, must appear in a source. "A charge was registered" never supports "you bought vans".
//   5. overlap   a statement about the prospect whose content words are mostly absent from every source is flagged
// What it cannot do: judge meaning or paraphrase. A claim worded very differently from its source is flagged, not guessed.

export type Source = { url: string; text: string };
export type TokenIssue = { token: string; kind: "date" | "number" | "name" | "assertion" | "overlap"; reason: string };
export type ClaimResult = { sentence: string; status: "supported" | "unsupported" | "not_a_claim"; issues: TokenIssue[]; supportedBy: string[] };
export type VerifyResult = { ok: boolean; flagged: ClaimResult[]; claims: ClaimResult[]; checkedSources: number; note: string };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MON_RE = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));
const NUM_WORDS: Record<string, string> = { two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", fifteen: "15", twenty: "20" };
const ASSERTIONS = ["bought", "purchased", "acquired", "invested", "expanded", "expanding", "moved", "relocated", "hired", "hiring", "launched", "won", "raised", "grew", "growing", "opened", "turnover", "revenue", "profit", "profits", "award", "awarded", "funding", "merged", "sold", "closed", "employees", "staff", "customers"];
const STOP = new Set("the a an and or but of to in on at for with from by as is are was were be been being it its this that these those i we you your our their they them he she his her my me us not no so if then than too very just also have has had do does did will would can could should about into over after before again more most some any all each both other such only own same up down out off here there when where why how what which who whom while because until during between through under above against which saw see seen noticed read looks look looking like".split(" "));
const GREET = /^(?:hi|hello|dear|hey)\s+([\p{L}'-]+)\s*,?\s*/iu;
const OPT_OUT = /\b(opt[- ]?out|unsubscribe|reply\s+["“']?(?:no|stop)\b|stop hearing)/i;
const CAP_SKIP = new Set(["Subject", "Hi", "Hello", "Dear", "Hey", "Thanks", "Regards", "Cheers", "Best", "Kind", "I", "Is", "Do", "Did", "Are", "Would", "Worth", "Reply", "Quick"]);

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'");
const stem = (w: string) => w.slice(0, 5);

type Index = { text: string; dateKeys: Set<string>; years: Set<string>; months: Set<string>; numbers: Set<string>; stems: Set<string> };

/** Dates in any common format -> keys "2023-06" and years "2023". */
function dateKeysIn(text: string) {
  const keys = new Set<string>(), years = new Set<string>(), months = new Set<string>();
  const t = norm(text);
  for (const m of t.matchAll(/\b(19|20)\d{2}-(\d{2})(?:-\d{2})?\b/g)) { keys.add(`${m[0].slice(0, 4)}-${m[2]}`); years.add(m[0].slice(0, 4)); months.add(MONTHS[Number(m[2]) - 1] ?? ""); }
  for (const m of t.matchAll(new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(${MON_RE})\\.?,?\\s+((?:19|20)\\d{2})\\b`, "g"))) { const i = monthIndex(m[1]); keys.add(`${m[2]}-${String(i + 1).padStart(2, "0")}`); years.add(m[2]); months.add(MONTHS[i]); }
  for (const m of t.matchAll(/\b(?:19|20)\d{2}\b/g)) years.add(m[0]);
  for (const m of t.matchAll(new RegExp(`\\b(${MON_RE})\\b`, "g"))) months.add(MONTHS[monthIndex(m[1])]);
  return { keys, years, months };
}

function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  const t = norm(text).replace(/(?:\b\d{1,2}(?:st|nd|rd|th)?\s+)?\b(?:19|20)\d{2}-\d{2}-\d{2}\b/g, " ").replace(new RegExp(`(?:\\b\\d{1,2}(?:st|nd|rd|th)?\\s+)?\\b${MON_RE}\\.?,?\\s+(?:19|20)\\d{2}\\b`, "g"), " ");
  for (const m of t.matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.add(m[0].replace(/,/g, "").replace(/\.0+$/, ""));
  for (const w of t.match(/[a-z]+/g) ?? []) if (NUM_WORDS[w]) out.add(NUM_WORDS[w]);
  return out;
}

function index(sources: Source[], allow: string[]): Index {
  const text = norm([...sources.map((s) => s.text), ...allow].join("\n"));
  const d = dateKeysIn(text);
  return { text, dateKeys: d.keys, years: d.years, months: d.months, numbers: numbersIn(text), stems: new Set((text.match(/[\p{L}]+/gu) ?? []).map(stem)) };
}

export function verifyClaims(input: { draft: string; sources: Source[]; /** Names that need no source: the sender, their firm and address. */ allow?: string[] }): VerifyResult {
  const ix = index(input.sources, input.allow ?? []);
  const lines = input.draft.split(/\n+/).map((l) => l.replace(/^subject:\s*/i, "").trim()).filter(Boolean);
  const sentences = lines.flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-Z"“])/));
  const claims = sentences.map((s) => checkSentence(s, ix, input.sources));
  const flagged = claims.filter((c) => c.status === "unsupported");
  return { ok: flagged.length === 0, flagged, claims, checkedSources: input.sources.length, note: "Conservative plain-code check of dates, numbers, names and assertions. A flag means: no gathered source supports this. Remove it, or find and cite a source. A pass does not prove the claim is true, only that a source you gathered says it." };
}

function checkSentence(raw: string, ix: Index, sources: Source[]): ClaimResult {
  let s = raw.trim();
  const issues: TokenIssue[] = [];
  const greet = GREET.exec(s);
  if (greet) {
    // "Hi Dave": the person addressed must be someone the sources know, or the sender allowed.
    if (!ix.text.includes(norm(greet[1]))) issues.push({ token: greet[1], kind: "name", reason: "The person addressed does not appear in any source." });
    s = s.slice(greet[0].length).trim();
  }
  if (!s || OPT_OUT.test(s)) return { sentence: raw, status: issues.length ? "unsupported" : "not_a_claim", issues, supportedBy: [] };
  const isQuestion = s.endsWith("?");

  // 1. dates
  const d = dateKeysIn(s);
  const dateTokens: string[] = [];
  for (const m of s.matchAll(new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(${MON_RE})\\.?,?\\s+((?:19|20)\\d{2})\\b`, "gi"))) {
    dateTokens.push(m[0]);
    const key = `${m[2]}-${String(monthIndex(m[1]) + 1).padStart(2, "0")}`;
    if (!ix.dateKeys.has(key)) issues.push({ token: m[0], kind: "date", reason: ix.years.has(m[2]) ? "That month and year do not appear together in any source." : "That date does not appear in any source." });
  }
  const rest = s.replace(new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(${MON_RE})\\.?,?\\s+(?:19|20)\\d{2}\\b`, "gi"), " ");
  for (const m of rest.matchAll(/\b(?:19|20)\d{2}\b/g)) { dateTokens.push(m[0]); if (!ix.years.has(m[0])) issues.push({ token: m[0], kind: "date", reason: "That year does not appear in any source." }); }
  for (const m of rest.matchAll(new RegExp(`\\b(${MON_RE})\\b(?!\\s+\\d)`, "g"))) {
    // A lone capitalised month ("the March filing"). "may" in lower case is the verb.
    if (m[1] === "May" && m.index === 0) continue;
    dateTokens.push(m[0]);
    if (!ix.months.has(MONTHS[monthIndex(m[1])])) issues.push({ token: m[0], kind: "date", reason: "That month does not appear in any source." });
  }

  // 2. numbers (dates and years removed first)
  const noDates = rest.replace(/\b(?:19|20)\d{2}\b/g, " ");
  const nums: string[] = [];
  for (const m of noDates.matchAll(/£?\d[\d,]*(?:\.\d+)?\s?(?:k|m|bn)?\b/gi)) nums.push(m[0].trim());
  for (const w of noDates.toLowerCase().match(/[a-z]+/g) ?? []) if (NUM_WORDS[w]) nums.push(w);
  for (const n of nums) {
    const key = (NUM_WORDS[n.toLowerCase()] ?? n.toLowerCase().replace(/[£,]/g, "").replace(/\s?(k|m|bn)$/, "")).replace(/\.0+$/, "");
    if (!ix.numbers.has(key)) issues.push({ token: n, kind: "number", reason: "That figure does not appear in any source." });
  }

  // 3. names: runs of capitalised words, not counting the sentence's first word
  const body = noDates;
  for (const m of body.matchAll(/[A-Z][\p{L}'&-]*(?:\s+[A-Z][\p{L}'&-]*)*/gu)) {
    let words = m[0].split(/\s+/);
    if (m.index === 0 && words.length === 1) continue; // grammar capital
    words = words.filter((w) => !CAP_SKIP.has(w) && !MONTHS.includes(w.toLowerCase()));
    if (m.index === 0 && words.length > 1 && ix.text.includes(norm(words[0])) === false && STOP.has(norm(words[0]))) words = words.slice(1);
    for (const w of words) if (!ix.text.includes(norm(w))) issues.push({ token: w, kind: "name", reason: "This name does not appear in any source." });
  }

  // 4. assertions about the prospect
  const addressed = /\b(you|your|you're|you've|they|their)\b/i.test(s);
  const lower = norm(s);
  const asserted = ASSERTIONS.filter((a) => new RegExp(`\\b${a}\\b`).test(lower));
  if (addressed || !isQuestion) for (const a of asserted) if (addressed && !ix.stems.has(stem(a))) issues.push({ token: a, kind: "assertion", reason: `No source says anything about "${a}". A charge or filing does not show what was bought or done.` });

  // 5. overlap: a statement about them with mostly unsourced content words
  if (addressed && !isQuestion) {
    const words = (lower.match(/[\p{L}]{4,}/gu) ?? []).filter((w) => !STOP.has(w));
    if (words.length >= 3) {
      const hit = words.filter((w) => ix.stems.has(stem(w))).length;
      if (hit / words.length < 0.5) issues.push({ token: s.slice(0, 60), kind: "overlap", reason: `Only ${hit} of ${words.length} key words appear in any source.` });
    }
  }

  const dedup = [...new Map(issues.map((i) => [i.kind + i.token, i])).values()];
  const checkable = dedup.length > 0 || dateTokens.length > 0 || nums.length > 0 || addressed || /[A-Z]/.test(body.slice(1)) && /[\p{Lu}]\w+\s+[\p{Lu}]/u.test(body);
  const supportedBy = dedup.length || !checkable ? [] : sources.filter((src) => norm(src.text).split(/\W+/).some((w) => w.length > 3 && lower.includes(w))).map((x) => x.url).slice(0, 3);
  return { sentence: raw, status: dedup.length ? "unsupported" : checkable ? "supported" : "not_a_claim", issues: dedup, supportedBy };
}
