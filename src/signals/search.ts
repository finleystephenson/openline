// Companies House advanced search, turned into plain candidate rows.

import { CH_PUBLIC, type ChClient } from "./companies-house.ts";

export type SearchInput = {
  sicCodes?: string[];
  /** Text matched against the registered office address (a town, county or postcode). The API has no radius search. */
  location?: string;
  /** Client-side filter: keep only registered offices whose postcode starts with one of these outward codes, e.g. ["LS1","LS2"]. Use it to approximate a radius. */
  postcodePrefixes?: string[];
  status?: "active" | "dissolved" | "liquidation" | "open" | "closed";
  incorporatedFrom?: string; // YYYY-MM-DD
  incorporatedTo?: string;
  limit?: number; // max 100 per call
  startIndex?: number;
};

export type Candidate = { companyNumber: string; name: string; status: string; incorporated?: string; sicCodes: string[]; postcode?: string; address?: string; sourceUrl: string };

export async function searchCompanies(ch: ChClient, a: SearchInput) {
  const size = Math.min(a.limit ?? 25, 100);
  const body = await ch.get<any>("/advanced-search/companies", {
    sic_codes: a.sicCodes?.join(","), location: a.location, company_status: a.status ?? "active", incorporated_from: a.incorporatedFrom, incorporated_to: a.incorporatedTo, size, start_index: a.startIndex,
  });
  const prefixes = a.postcodePrefixes?.map((p) => p.replace(/\s+/g, "").toUpperCase());
  const all: Candidate[] = (body?.items ?? []).map((i: any) => {
    const ro = i.registered_office_address ?? {};
    return { companyNumber: i.company_number, name: i.company_name, status: i.company_status, incorporated: i.date_of_creation, sicCodes: i.sic_codes ?? [], postcode: ro.postal_code, address: [ro.address_line_1, ro.locality, ro.postal_code].filter(Boolean).join(", "), sourceUrl: `${CH_PUBLIC}/company/${i.company_number}` };
  });
  const companies = prefixes?.length ? all.filter((c) => c.postcode && prefixes.some((p) => c.postcode!.replace(/\s+/g, "").toUpperCase().startsWith(p))) : all;
  return {
    asOf: new Date().toISOString().slice(0, 10), totalHits: body?.hits ?? 0, returned: companies.length, companies,
    notes: [
      "The registered office is often an accountant's address. Check where they really trade before saying 'near <place>'.",
      "Limited companies and LLPs are corporate subscribers; sole traders are not on this register at all.",
      ...(prefixes?.length ? [`Filtered client-side to postcodes starting ${prefixes.join(", ")}; the API cannot search by radius.`] : []),
    ],
  };
}
