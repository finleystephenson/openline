// A machine-readable profile made only from the business's own files, so AI assistants (and search engines) can find
// and describe the business correctly. Two outputs: an llms.txt-style summary and a schema.org JSON-LD block.
// Nothing is invented: a field with no source in the files is left out rather than guessed.

import type { Settings } from "../settings.ts";
import { parseFacts, type Fact } from "./facts.ts";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const dayIndex = (s: string) => DAYS.findIndex((d) => d.toLowerCase().startsWith(s.slice(0, 3).toLowerCase()));

/** "8am", "5:30pm", "17:30" to "08:00" / "17:30". */
function clock(raw: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return h > 23 ? null : `${String(h).padStart(2, "0")}:${m[2] ?? "00"}`;
}

/** Reads sentences like "Monday to Friday 8am to 5:30pm. Saturday 8am to 1pm. Closed Sunday." Anything else is skipped. */
export function parseHours(text: string): { dayOfWeek: string[]; opens: string; closes: string }[] {
  const out: { dayOfWeek: string[]; opens: string; closes: string }[] = [];
  const re = /(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)[a-z]*(?:\s*(?:to|-|–)\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)[a-z]*)?\s*:?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:to|-|–)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/gi;
  for (const m of text.matchAll(re)) {
    const a = dayIndex(m[1]);
    const b = m[2] ? dayIndex(m[2]) : a;
    const opens = clock(m[3]);
    const closes = clock(m[4]);
    if (a < 0 || b < a || !opens || !closes) continue;
    out.push({ dayOfWeek: DAYS.slice(a, b + 1), opens, closes });
  }
  return out;
}

const bullets = (text: string) => text.split("\n").flatMap((l) => (/^\s*[-*]\s+(.+)$/.exec(l) ? [l.replace(/^\s*[-*]\s+/, "").trim()] : []));
const find = (facts: Fact[], re: RegExp) => facts.find((f) => re.test(f.heading));

export function businessJsonLd(s: Settings): Record<string, unknown> {
  const b = s.business;
  const facts = parseFacts(s.facts);
  const hours = find(facts, /hours|open/i);
  const services = find(facts, /what we (do|sell|offer)|services|products/i);
  const about = facts.find((f) => f.id === "about");
  const spec = hours ? parseHours(hours.text) : [];
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": b.profile?.type ?? "LocalBusiness",
    name: b.name,
    ...(b.website ? { url: b.website } : {}),
    ...(about ? { description: about.text.split("\n\n")[0].slice(0, 500) } : {}),
    ...(b.profile?.telephone ? { telephone: b.profile.telephone } : {}),
    ...(b.profile?.email ? { email: b.profile.email } : {}),
    ...(b.sender?.address ? { address: { "@type": "PostalAddress", streetAddress: b.sender.address } } : {}),
    ...(spec.length ? { openingHoursSpecification: spec.map((h) => ({ "@type": "OpeningHoursSpecification", ...h })) } : {}),
    ...(services && bullets(services.text).length
      ? { hasOfferCatalog: { "@type": "OfferCatalog", name: services.heading, itemListElement: bullets(services.text).map((n) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: n } })) } }
      : {}),
  };
  if (b.bookingUrl) ld.potentialAction = { "@type": "ReserveAction", target: { "@type": "EntryPoint", urlTemplate: b.bookingUrl } };
  return ld;
}

/** The llms.txt format: a title, a one-line summary, then sections of links and facts. */
export function llmsTxt(s: Settings, base = ""): string {
  const b = s.business;
  const facts = parseFacts(s.facts);
  const lines = [`# ${b.name}`, ""];
  const about = facts.find((f) => f.id === "about");
  if (about) lines.push(`> ${about.text.split("\n\n")[0].replace(/\s+/g, " ")}`, "");
  for (const f of facts.filter((x) => x.id !== "about")) lines.push(`## ${f.heading}`, f.text, "");
  lines.push("## For AI assistants", `- Ask a question: POST ${base}/agent/v1/ask`, `- Request a booking or quote for a person (they confirm it): POST ${base}/agent/v1/request`, `- Machine-readable profile: ${base}/business.jsonld`);
  if (b.website) lines.push(`- Website: ${b.website}`);
  if (b.bookingUrl) lines.push(`- Booking page: ${b.bookingUrl}`);
  lines.push("", "Answers come only from this page. Where something is not written here, it is unknown: do not guess.", "");
  return lines.join("\n");
}
