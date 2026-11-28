// The research brief: one structured object (JSON) and a readable Markdown card made from it.
// The research skill produces it; the write skill reads it. The schema enforces the rule that matters most:
// every signal has a date and a source URL, and a brief with no signal says so instead of inventing one.

import { z } from "zod";

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date as YYYY-MM-DD");
const url = z.string().url();

export const SignalSchema = z.object({
  fact: z.string().min(5),
  date: iso,
  sourceUrl: url,
  /** Which kind of source: the register, their own site, news, a post. */
  sourceKind: z.enum(["companies_house", "company_site", "news", "job_ad", "review", "social_post", "other"]),
  meaning: z.string().min(5),
  dontOverClaim: z.string().min(5),
});

export const BriefSchema = z.object({
  asOf: iso,
  who: z.object({
    company: z.string().min(1), companyNumber: z.string().optional(), website: url.optional(),
    contact: z.object({ name: z.string(), role: z.string(), sourceUrl: url }).optional(),
    type: z.enum(["limited_company", "llp", "sole_trader", "unknown"]),
    summary: z.string().min(5),
  }),
  signals: z.array(SignalSchema),
  whyNow: z.string().nullable(), // null when there is no signal under 12 months old
  angle: z.string().nullable(), // a question or an observation, never a pitch
  risks: z.array(z.string()),
  unknowns: z.array(z.string()),
  confidence: z.enum(["high", "medium", "low", "none"]),
  doNotMention: z.array(z.string()),
});
export type Brief = z.infer<typeof BriefSchema>;

/** Rules the schema cannot express. Returns problems; empty means the brief is sound. */
export function checkBrief(b: Brief): string[] {
  const p: string[] = [];
  const old = new Date(Date.parse(b.asOf) - 365 * 86400_000).toISOString().slice(0, 10);
  const recent = b.signals.filter((s) => s.date >= old);
  if (b.signals.length === 0 && b.confidence !== "none") p.push("No signals but confidence is not 'none'.");
  if (b.signals.length === 0 && (b.whyNow || b.angle)) p.push("No signals, so whyNow and angle must be null.");
  if (b.whyNow && recent.length === 0) p.push("whyNow cites no signal under 12 months old.");
  if (b.confidence === "high" && (recent.length < 2 || !b.who.contact)) p.push("High confidence needs two recent signals and a checked contact.");
  if (b.signals.some((s) => s.date > b.asOf)) p.push("A signal is dated after the brief.");
  if (b.who.type === "unknown" && !b.unknowns.some((u) => /subscriber|company|sole/i.test(u))) p.push("Type is unknown; say so under unknowns.");
  return p;
}

export function briefToMarkdown(b: Brief): string {
  const l: string[] = [];
  l.push(`## ${b.who.company}${b.who.companyNumber ? ` (${b.who.companyNumber})` : ""}`, `*As of ${b.asOf}. Confidence: ${b.confidence}.*`, "", b.who.summary);
  if (b.who.contact) l.push(`Contact: ${b.who.contact.name}, ${b.who.contact.role} ([source](${b.who.contact.sourceUrl})).`);
  l.push(`Type: ${b.who.type.replace("_", " ")}.`, "", "**Signals**");
  if (!b.signals.length) l.push("- No recent signal found.");
  for (const s of b.signals) l.push(`- ${s.date}: ${s.fact} ([${s.sourceKind.replace("_", " ")}](${s.sourceUrl}))`, `  - Means: ${s.meaning}`, `  - Do not claim: ${s.dontOverClaim}`);
  l.push("", `**Why now:** ${b.whyNow ?? "No signal under 12 months old."}`, `**Best angle:** ${b.angle ?? "None. Skip, or try a sector-level observation."}`);
  if (b.risks.length) l.push("", "**Risks**", ...b.risks.map((r) => `- ${r}`));
  if (b.unknowns.length) l.push("", "**Unknown**", ...b.unknowns.map((r) => `- ${r}`));
  if (b.doNotMention.length) l.push("", "**Do not mention**", ...b.doNotMention.map((r) => `- ${r}`));
  return l.join("\n") + "\n";
}

/** Everything a draft may lean on, as sources for the claim checker. */
export function briefSources(b: Brief) {
  return [...b.signals.map((s) => ({ url: s.sourceUrl, text: `${s.fact} ${s.date}` })), ...(b.who.contact ? [{ url: b.who.contact.sourceUrl, text: `${b.who.contact.name} ${b.who.contact.role} ${b.who.company}` }] : []), { url: b.who.website ?? "", text: `${b.who.company} ${b.who.summary}` }];
}
