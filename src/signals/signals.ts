// Turns raw Companies House records into dated, sourced signals with a plain meaning and a "don't over-claim" note.
// Plain code, no model: the same input always gives the same signals.

import { CH_PUBLIC, type ChClient } from "./companies-house.ts";

export type Signal = {
  type: "incorporated" | "accounts" | "officer_appointed" | "officer_resigned" | "charge_created" | "charge_satisfied" | "address_change" | "filing" | "status";
  date: string; // YYYY-MM-DD
  fact: string; // what the register says, in plain words
  meaning: string; // why it might matter to a seller
  dontOverClaim: string; // what NOT to say from it
  sourceUrl: string;
};

export type CompanyCard = { companyNumber: string; name: string; status: string; incorporated?: string; sicCodes: string[]; address?: string; postcode?: string; sourceUrl: string };
export type CompanySignals = { company: CompanyCard; signals: Signal[]; accounts?: { type?: string; sizeBand: string; madeUpTo?: string }; asOf: string; sources: { url: string; text: string }[] };

const pageUrl = (n: string, tab = "") => `${CH_PUBLIC}/company/${n}${tab}`;
const dmy = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const addr = (a: any) => (a ? [a.premises, a.address_line_1, a.address_line_2, a.locality, a.region, a.postal_code].filter(Boolean).join(", ") : undefined);
/** "Smith, John Q" -> "John Q Smith". The register stores surname first, in capitals for some. */
export const tidyName = (n: string) => {
  const [sur, rest] = n.includes(",") ? [n.split(",")[0], n.split(",").slice(1).join(",")] : ["", n];
  const t = (s: string) => s.trim().toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  return t(`${rest} ${sur}`).replace(/\s+/g, " ").trim();
};

/** Accounts type -> a size band. It is the filing regime, not turnover; the note says so. */
export function sizeBand(type?: string): string {
  switch (type) {
    case "dormant": return "dormant";
    case "micro-entity": return "micro (filing regime)";
    case "total-exemption-small": case "total-exemption-full": case "small": case "unaudited-abridged": case "audited-abridged": return "small (filing regime)";
    case "full": case "group": case "interim": case "initial": return "medium or larger, or newly formed (filing regime)";
    default: return "unknown";
  }
}

export async function companySignals(ch: ChClient, companyNumber: string, opts: { now?: Date; recentDays?: number; maxSignals?: number } = {}): Promise<CompanySignals | null> {
  const n = companyNumber.trim().toUpperCase().padStart(8, "0");
  const now = opts.now ?? new Date();
  const asOf = now.toISOString().slice(0, 10);
  const profile = await ch.get<any>(`/company/${n}`);
  if (!profile) return null;
  const [filings, officers, charges] = await Promise.all([ch.get<any>(`/company/${n}/filing-history`, { items_per_page: 25 }), ch.get<any>(`/company/${n}/officers`, { items_per_page: 50 }), profile.has_charges ? ch.get<any>(`/company/${n}/charges`) : Promise.resolve(null)]);

  const company: CompanyCard = { companyNumber: n, name: profile.company_name, status: profile.company_status, incorporated: profile.date_of_creation, sicCodes: profile.sic_codes ?? [], address: addr(profile.registered_office_address), postcode: profile.registered_office_address?.postal_code, sourceUrl: pageUrl(n) };
  const signals: Signal[] = [];
  const registeredOffice = "Companies House shows the registered office, which is often an accountant's address, not where they trade.";

  if (company.incorporated) signals.push({ type: "incorporated", date: company.incorporated, fact: `${company.name} was incorporated on ${dmy(company.incorporated)}.`, meaning: "Tells you the age of the company.", dontOverClaim: "Age says nothing about how long the people have been trading; the owners may have run an earlier business.", sourceUrl: pageUrl(n) });
  if (company.status !== "active") signals.push({ type: "status", date: asOf, fact: `Status on the register: ${company.status}.`, meaning: "Not active: do not contact for sales.", dontOverClaim: "Do not guess why.", sourceUrl: pageUrl(n) });

  const last = profile.accounts?.last_accounts;
  const band = sizeBand(last?.type);
  if (last?.made_up_to) signals.push({ type: "accounts", date: last.made_up_to, fact: `Latest accounts (${last.type ?? "type not given"}) made up to ${dmy(last.made_up_to)}; filing regime: ${band}.`, meaning: "A rough size band: micro and small filers are the owner-run end of the market.", dontOverClaim: "The type is a filing choice. It does not tell you turnover, profit or headcount.", sourceUrl: pageUrl(n, "/filing-history") });

  for (const o of officers?.items ?? []) {
    const name = tidyName(o.name);
    const role = String(o.officer_role ?? "officer").replace(/-/g, " ");
    if (o.appointed_on) signals.push({ type: "officer_appointed", date: o.appointed_on, fact: `${name} was appointed ${role} on ${dmy(o.appointed_on)}.`, meaning: "A new director or secretary can mean a change of ownership, growth, or a new decision-maker.", dontOverClaim: "Appointment is not a hire announcement; it may be a family member or the accountant. Check the person's role on the company's own site.", sourceUrl: pageUrl(n, "/officers") });
    if (o.resigned_on) signals.push({ type: "officer_resigned", date: o.resigned_on, fact: `${name} resigned as ${role} on ${dmy(o.resigned_on)}.`, meaning: "Someone who may have been your contact has left the register.", dontOverClaim: "Do not say they left the business; they may still work there. Do not address them as the director.", sourceUrl: pageUrl(n, "/officers") });
  }

  for (const c of charges?.items ?? []) {
    const lender = (c.persons_entitled ?? []).map((p: any) => p.name).filter(Boolean).join(", ") || "a lender not named on the register";
    const kind = c.classification?.description ?? "a charge";
    if (c.created_on) signals.push({ type: "charge_created", date: c.created_on, fact: `A charge in favour of ${lender} was registered on ${dmy(c.created_on)} (${kind}).`, meaning: "Finance of some kind was secured against the company: often a sign of investment or growth, and asset finance means equipment or vehicles.", dontOverClaim: "A charge shows finance exists, not what it bought, how much, or whether it is still live. Never write 'you bought vans'.", sourceUrl: pageUrl(n, "/charges") });
    if (c.satisfied_on) signals.push({ type: "charge_satisfied", date: c.satisfied_on, fact: `The charge in favour of ${lender} was marked satisfied on ${dmy(c.satisfied_on)}.`, meaning: "Finance repaid or released: the asset may be due for replacement, or they may have budget free.", dontOverClaim: "Satisfied means the register was updated; it does not say what was repaid or why.", sourceUrl: pageUrl(n, "/charges") });
  }

  for (const f of filings?.items ?? []) {
    if (!f.date) continue;
    const isAddress = f.category === "address" || /registered-office|change-registered/.test(String(f.description) + String(f.type));
    if (isAddress) signals.push({ type: "address_change", date: f.date, fact: `Registered office changed on ${dmy(f.date)}.`, meaning: "A move, or a change of accountant. A move can mean growth or a new site.", dontOverClaim: `${registeredOffice} Do not say they moved premises.`, sourceUrl: f.links?.self ? `${CH_PUBLIC}${f.links.self}` : pageUrl(n, "/filing-history") });
    else if (f.category !== "accounts" && f.category !== "officers" && f.category !== "mortgage") signals.push({ type: "filing", date: f.date, fact: `Filed on ${dmy(f.date)}: ${String(f.description ?? f.type).replace(/-/g, " ")}.`, meaning: "Recent filings show the company is active and what changed.", dontOverClaim: "Read what the filing is before you mention it; most are routine.", sourceUrl: pageUrl(n, "/filing-history") });
  }

  signals.sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
  const cutoff = new Date(now.getTime() - (opts.recentDays ?? 730) * 86400_000).toISOString().slice(0, 10);
  // Keep recent signals; incorporation and accounts are kept as background whatever their age.
  const kept = signals.filter((s) => s.date >= cutoff || s.type === "incorporated" || s.type === "accounts" || s.type === "status").slice(0, opts.maxSignals ?? 30);
  return { company, signals: kept, accounts: last ? { type: last.type, sizeBand: band, madeUpTo: last.made_up_to } : undefined, asOf, // Sources use every signal, old ones too: a true claim about an old appointment must not be flagged just because it is not 'recent'.
    sources: [...sourcesFrom(signals), ...registerFacts(company, officers?.items ?? [])] };
}

/** Who and what the register lists today, so a draft can say "Dorothy" or "Leeds" without a signal behind it. */
function registerFacts(c: CompanyCard, officers: any[]): { url: string; text: string }[] {
  const current = officers.filter((o) => !o.resigned_on).map((o) => `${tidyName(o.name)} (${String(o.officer_role).replace(/-/g, " ")})`);
  return [
    { url: c.sourceUrl, text: `${c.name}, company number ${c.companyNumber}, ${c.status}, registered office ${c.address ?? "unknown"}, SIC ${c.sicCodes.join(" ")}.` },
    ...(current.length ? [{ url: c.sourceUrl + "/officers", text: `Current officers on the register: ${current.join(", ")}.` }] : []),
  ];
}

/** The signals as source text, ready to hand to the claim checker. */
export function sourcesFrom(signals: Signal[]): { url: string; text: string }[] {
  return signals.map((s) => ({ url: s.sourceUrl, text: `${s.fact} (${s.date})` }));
}
