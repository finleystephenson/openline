// The business's own facts, cut into sections an outside AI assistant can be answered from.
//
// Why no model here: a customer's AI is a stranger, and text from strangers can carry instructions. So answers are
// found by plain keyword matching against facts.md and returned word for word. There is nothing to talk into saying
// something new: the worst a hostile question can do is match nothing and get "unknown".

export type Fact = { id: string; heading: string; text: string };
export type Source = { file: "facts.md"; section: string; id: string };
export type Answer = { topic: string; answer: string; source: Source };
export type Answered = { status: "known"; answers: Answer[]; notes: string[] } | { status: "unknown"; answers: []; notes: string[] };

/** Sections written for the business's own AI ("what the assistant must not do") are never shown to outsiders. */
const INTERNAL = /\b(assistant|must not|internal|private|do not share|staff only)\b/i;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";

/** Splits facts.md at "## " headings. Text before the first heading becomes "About". */
export function parseFacts(markdown: string): Fact[] {
  const facts: Fact[] = [];
  let heading = "About";
  let lines: string[] = [];
  const flush = () => {
    const text = lines.join("\n").replace(/^# .*$/m, "").trim();
    if (text && !INTERNAL.test(heading)) facts.push({ id: slug(heading), heading, text });
    lines = [];
  };
  for (const line of markdown.split("\n")) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { flush(); heading = h[1]; } else lines.push(line);
  }
  flush();
  return facts;
}

// Words that mean the same thing to a customer, so "when are you open?" finds "Opening hours".
const GROUPS: string[][] = [
  ["hour", "open", "opening", "close", "closed", "closing", "when", "time", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "weekend", "late"],
  ["price", "cost", "much", "quote", "fee", "charge", "rate", "cheap", "expensive", "pay", "payment", "afford"],
  ["book", "booking", "appointment", "slot", "available", "availability", "reserve", "schedule", "visit"],
  ["service", "offer", "sell", "do", "does", "work", "repair", "fix", "help", "provide", "product"],
  ["where", "address", "location", "find", "directions", "parking", "contact", "phone", "call", "email"],
  ["policy", "refund", "return", "cancel", "cancellation", "warranty", "guarantee", "deposit", "terms"],
];
const STOP = new Set(["a", "an", "the", "is", "are", "you", "your", "do", "does", "can", "i", "we", "my", "me", "to", "of", "for", "and", "or", "in", "on", "at", "it", "what", "how", "any", "have", "has", "please", "there", "this", "that", "with", "be", "will", "would", "could"]);

const stem = (w: string) => w.replace(/(ing|s)$/, "");
const tokens = (s: string): Set<string> => new Set(s.toLowerCase().match(/[a-z0-9£]+/g)?.filter((w) => !STOP.has(w) || w === "do").map(stem) ?? []);
const groupsOf = (t: Set<string>) => GROUPS.map((g, i) => (g.some((w) => t.has(stem(w))) ? i : -1)).filter((i) => i >= 0);

/** Scores a fact against a question: heading and shared topic words count most, shared body words a little. */
function score(question: Set<string>, qGroups: number[], f: Fact): number {
  const head = tokens(f.heading);
  const hGroups = groupsOf(head);
  let s = 0;
  for (const w of question) if (head.has(w)) s += 3;
  for (const g of qGroups) if (hGroups.includes(g)) s += 3;
  const body = tokens(f.text);
  for (const w of question) if (body.has(w) && w.length > 3) s += 1;
  return s;
}

/** Up to two facts, best first, each word for word with a pointer to where it came from. Nothing found means "unknown". */
export function answerFrom(facts: Fact[], question: string): Answered {
  const q = tokens(question.slice(0, 500));
  const qGroups = groupsOf(q);
  const ranked = facts.map((f) => ({ f, s: score(q, qGroups, f) })).filter((x) => x.s >= 3).sort((a, b) => b.s - a.s).slice(0, 2);
  const notes: string[] = [];
  if (qGroups.includes(2)) notes.push("Live availability is not published. Use the booking request: a person confirms the time.");
  if (ranked.length === 0) return { status: "unknown", answers: [], notes: ["The business has not published an answer to this. Do not guess. A booking request or a message to a person can settle it."] };
  return {
    status: "known",
    answers: ranked.map(({ f }) => ({ topic: f.heading, answer: f.text, source: { file: "facts.md", section: f.heading, id: f.id } })),
    notes,
  };
}
