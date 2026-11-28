// Tests use recorded-shape fixtures (fixtures/*.json, made-up firms). No network, no key spent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer, parseScopes } from "../mcp.ts";
import { createRuntime } from "../runtime.ts";
import { loadSettings } from "../settings.ts";
import { BriefSchema, briefToMarkdown, checkBrief } from "./brief.ts";
import { createChClient, fileCache, memoryCache, NO_KEY_MESSAGE, rateLimiter, type Fetch } from "./companies-house.ts";
import { searchCompanies } from "./search.ts";
import { companySignals } from "./signals.ts";
import { verifyClaims } from "./verify.ts";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8");
const routes: Record<string, string> = { "/company/09999001/officers": fx("officers"), "/company/09999001/charges": fx("charges"), "/company/09999001/filing-history": fx("filing-history"), "/company/09999001": fx("profile"), "/advanced-search/companies": fx("search") };
const calls: { url: string; auth: string }[] = [];
const fakeFetch: Fetch = async (url, init) => {
  calls.push({ url, auth: init.headers.Authorization });
  const path = new URL(url).pathname;
  return path in routes ? { status: 200, text: async () => routes[path] } : { status: 404, text: async () => "{}" };
};
const client = () => createChClient({ apiKey: "test-key", fetch: fakeFetch, cache: memoryCache(), limit: async () => {} });
const NOW = new Date("2026-11-26T00:00:00Z");

test("no API key fails clearly, with how to get one", () => {
  assert.throws(() => createChClient({}), (e: Error) => e.message === NO_KEY_MESSAGE && /developer\.company-information/.test(e.message));
});

test("the key is sent as basic auth with an empty password, and repeat calls come from the cache", async () => {
  calls.length = 0;
  const c = client();
  await c.get("/company/09999001");
  await c.get("/company/09999001");
  assert.equal(calls.length, 1);
  assert.equal(c.requests, 1);
  assert.equal(calls[0].auth, "Basic " + Buffer.from("test-key:").toString("base64"));
});

test("429 and 401 give plain-English errors; 404 is null", async () => {
  const mk = (status: number) => createChClient({ apiKey: "k", fetch: async () => ({ status, text: async () => "{}" }), limit: async () => {} });
  await assert.rejects(mk(429).get("/x"), /600 requests per 5 minutes/);
  await assert.rejects(mk(401).get("/x"), /REST key/);
  assert.equal(await mk(404).get("/x"), null);
});

test("the rate limiter waits instead of exceeding the window", async () => {
  let t = 0;
  const waits: number[] = [];
  const limit = rateLimiter(3, 1000, () => t, async (ms) => { waits.push(ms); t += ms; });
  for (let i = 0; i < 4; i++) await limit();
  assert.deepEqual(waits, [1000]);
});

test("file cache survives a new instance", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "chc-"));
  fileCache(dir).set("k", { a: 1 });
  assert.deepEqual(fileCache(dir).get("k"), { a: 1 });
});

test("search returns candidates with source URLs and filters by postcode prefix", async () => {
  const all = await searchCompanies(client(), { sicCodes: ["43220"], location: "Yorkshire" });
  assert.equal(all.companies.length, 2);
  assert.match(all.companies[0].sourceUrl, /find-and-update\.company-information\.service\.gov\.uk\/company\/09999001/);
  const leeds = await searchCompanies(client(), { postcodePrefixes: ["LS"] });
  assert.deepEqual(leeds.companies.map((c) => c.name), ["MARROWGATE HEATING LTD"]);
  assert.ok(calls.some((c) => c.url.includes("sic_codes=43220") && c.url.includes("company_status=active")));
});

test("signals are dated, sourced and carry a don't-over-claim note", async () => {
  const r = (await companySignals(client(), "9999001", { now: NOW }))!;
  assert.equal(r.company.name, "MARROWGATE HEATING LTD");
  const byType = (t: string) => r.signals.filter((s) => s.type === t);
  assert.equal(byType("charge_created")[0].date, "2025-06-14");
  assert.match(byType("charge_created")[0].fact, /Fenwick Asset Finance Limited.*14 June 2025/);
  assert.match(byType("charge_created")[0].dontOverClaim, /not what it bought/);
  assert.match(byType("officer_appointed").map((s) => s.fact).join(" "), /Tomas Braye was appointed director on 2 June 2026/);
  assert.match(byType("officer_resigned")[0].fact, /Rhys Pennick resigned as secretary on 15 September 2026/);
  assert.equal(byType("address_change")[0].date, "2026-08-04");
  assert.equal(r.accounts?.sizeBand, "micro (filing regime)");
  assert.equal(byType("charge_satisfied").length, 0, "a 2023 satisfaction is older than the 24-month window");
  for (const s of r.signals) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(s.date) && s.sourceUrl.startsWith("https://") && s.meaning && s.dontOverClaim);
  assert.deepEqual([...r.signals].map((s) => s.date), [...r.signals].map((s) => s.date).sort().reverse());
});

test("an unknown company number is null, not an error", async () => {
  assert.equal(await companySignals(client(), "00000000"), null);
});

test("verify: supported claims pass; wrong date, invented number and 'bought vans' are flagged", async () => {
  const sig = (await companySignals(client(), "09999001", { now: NOW }))!;
  const sources = sig.sources;
  const good = verifyClaims({ draft: "Hi Dorothy, I saw Fenwick Asset Finance Limited registered a charge on Marrowgate Heating in June 2025. Is replacing equipment on your list?", sources });
  assert.deepEqual(good.flagged, [], JSON.stringify(good.flagged));
  const bad = verifyClaims({ draft: "Hi Dorothy, Marrowgate Heating registered finance in April 2025. You now run 14 engineers. You bought new vans last year.", sources });
  const kinds = bad.flagged.flatMap((f) => f.issues.map((i) => `${i.kind}:${i.token}`));
  assert.ok(kinds.some((k) => k.startsWith("date:April 2025")), kinds.join());
  assert.ok(kinds.some((k) => k === "number:14"), kinds.join());
  assert.ok(kinds.some((k) => k === "assertion:bought"), kinds.join());
});

test("verify: allow-listed sender details and the opt-out line need no source", () => {
  const r = verifyClaims({ draft: "Sam, Aire Vans, 12 Mill Lane, Leeds.\nReply \"no\" to stop hearing from us.", sources: [], allow: ["Sam", "Aire Vans", "12 Mill Lane", "Leeds"] });
  assert.deepEqual(r.flagged, []);
});

test("brief: schema, rules and Markdown card", () => {
  const brief = BriefSchema.parse({
    asOf: "2026-11-26",
    who: { company: "Marrowgate Heating Ltd", companyNumber: "09999001", type: "limited_company", summary: "Heating installer in Leeds, incorporated 2019.", contact: { name: "Dorothy Hale", role: "Director", sourceUrl: "https://example.test/about" } },
    signals: [{ fact: "A charge was registered on 14 June 2026.", date: "2026-06-14", sourceUrl: "https://find-and-update.company-information.service.gov.uk/company/09999001/charges", sourceKind: "companies_house", meaning: "Finance exists.", dontOverClaim: "Not what it bought." }],
    whyNow: "Finance registered five months ago.", angle: "Ask whether vehicle replacement is planned.", risks: ["Registered office may be the accountant's."], unknowns: ["What the finance was for."], confidence: "medium", doNotMention: [],
  });
  assert.deepEqual(checkBrief(brief), []);
  const md = briefToMarkdown(brief);
  assert.match(md, /Confidence: medium/);
  assert.match(md, /2026-06-14: A charge was registered/);
  assert.ok(checkBrief({ ...brief, confidence: "high" }).length > 0, "high needs two recent signals");
  assert.ok(checkBrief({ ...brief, signals: [], whyNow: "x", confidence: "none" }).length > 0, "no signals, no why now");
});

test("MCP: the three tools are read scope, and the signal tools fail clearly without a key", async () => {
  const rt = createRuntime(loadSettings({ DATABASE_PATH: ":memory:", BUSINESS_DIR: "src/example" }), { model: false });
  for (const [scopes, expect] of [["propose", false], ["read", true]] as const) {
    const server = buildMcpServer(rt, parseScopes(scopes), "sam");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), c.connect(b)]);
    const names = (await c.listTools()).tools.map((t) => t.name);
    assert.equal(["openline_companies_search", "openline_company_signals", "openline_verify_claims"].every((n) => names.includes(n)), expect);
    if (expect) {
      const r = (await c.callTool({ name: "openline_companies_search", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /COMPANIES_HOUSE_API_KEY/);
      const v = (await c.callTool({ name: "openline_verify_claims", arguments: { draft: "You raised 3 million in 2024.", sources: [] } })) as { content: { text: string }[] };
      assert.equal(JSON.parse(v.content[0].text).ok, false);
    }
  }
});
