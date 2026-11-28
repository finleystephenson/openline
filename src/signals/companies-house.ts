// A small, careful client for the UK Companies House public API (free, official, lawful).
//
// Why it exists: the user's AI can search the web but cannot make authenticated, rate-limited, cached calls to the
// register. This does that and nothing else. No scraping, no LinkedIn.
//
// Limit: 600 requests per 5 minutes per key, then HTTP 429 for the rest of the window
// (https://developer-specs.company-information.service.gov.uk/guides/rateLimiting). We stay under it on our side,
// with a margin, and cache so repeat questions cost nothing.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CH_BASE = "https://api.company-information.service.gov.uk";
export const CH_PUBLIC = "https://find-and-update.company-information.service.gov.uk";
export const NO_KEY_MESSAGE =
  "No Companies House API key. It is free: sign in at https://developer.company-information.service.gov.uk, create an application, add a REST key, then set COMPANIES_HOUSE_API_KEY in .env. See docs/prospecting.md.";

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; text(): Promise<string> }>;
export type Cache = { get(key: string): unknown | undefined; set(key: string, value: unknown): void };

/** In-memory cache with an expiry. Tests and one-off runs. */
export function memoryCache(ttlMs = 6 * 3600_000, now: () => number = Date.now): Cache {
  const m = new Map<string, { at: number; v: unknown }>();
  return {
    get: (k) => {
      const e = m.get(k);
      return e && now() - e.at < ttlMs ? e.v : undefined;
    },
    set: (k, v) => void m.set(k, { at: now(), v }),
  };
}

/** One small JSON file per request, so a 500-prospect batch survives a restart and never pays twice. */
export function fileCache(dir: string, ttlMs = 24 * 3600_000, now: () => number = Date.now): Cache {
  mkdirSync(dir, { recursive: true });
  const path = (k: string) => join(dir, createHash("sha256").update(k).digest("hex").slice(0, 32) + ".json");
  return {
    get: (k) => {
      try {
        const e = JSON.parse(readFileSync(path(k), "utf8")) as { at: number; v: unknown };
        return now() - e.at < ttlMs ? e.v : undefined;
      } catch {
        return undefined;
      }
    },
    set: (k, v) => writeFileSync(path(k), JSON.stringify({ at: now(), v })),
  };
}

/** Sliding window: at most `max` calls per `windowMs`; waits when full rather than hitting the 429. */
export function rateLimiter(max = 500, windowMs = 300_000, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const times: number[] = [];
  return async () => {
    for (;;) {
      const t = now();
      while (times.length && t - times[0] >= windowMs) times.shift();
      if (times.length < max) {
        times.push(t);
        return;
      }
      await sleep(times[0] + windowMs - t);
    }
  };
}

export type ChClient = {
  /** GET a path (with query) from the API. Returns null for 404. Cached. */
  get<T = any>(path: string, query?: Record<string, string | number | undefined>): Promise<T | null>;
  requests: number; // real network calls made (cache hits are not counted)
};

export function createChClient(opts: { apiKey?: string; fetch?: Fetch; cache?: Cache; limit?: () => Promise<void> }): ChClient {
  if (!opts.apiKey) throw new Error(NO_KEY_MESSAGE);
  const doFetch: Fetch = opts.fetch ?? ((u, i) => fetch(u, i));
  const cache = opts.cache ?? memoryCache();
  const limit = opts.limit ?? rateLimiter();
  // The key is the basic-auth username with an empty password.
  const auth = "Basic " + Buffer.from(`${opts.apiKey}:`).toString("base64");
  const client: ChClient = {
    requests: 0,
    async get(path, query = {}) {
      const qs = Object.entries(query).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
      const url = `${CH_BASE}${path}${qs ? "?" + qs : ""}`;
      const hit = cache.get(url);
      if (hit !== undefined) return hit as never;
      await limit();
      client.requests++;
      const r = await doFetch(url, { headers: { Authorization: auth, Accept: "application/json" } });
      if (r.status === 404) return null;
      if (r.status === 401) throw new Error("Companies House rejected the API key (401). Check COMPANIES_HOUSE_API_KEY is a REST key, not a stream key.");
      if (r.status === 429) throw new Error("Companies House rate limit hit (429): 600 requests per 5 minutes. Wait for the window to reset; cached results are still free.");
      if (r.status !== 200) throw new Error(`Companies House returned ${r.status} for ${path}.`);
      const body = JSON.parse(await r.text());
      cache.set(url, body);
      return body;
    },
  };
  return client;
}
