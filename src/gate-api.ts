// The send gate as a service, for tools that send on their own (n8n, Make, a script).
//
//   POST /gate/v1/check    "may I send this?"  -> allowed, needs_approval (queued for a person) or blocked, and the exact text
//   GET  /gate/v1/approvals/:id   where a queued message got to
//   POST /gate/v1/record   "I sent it."        -> logged and counted toward the daily caps, with a compliance verdict
//
// Honest limit: this cannot stop a send the other tool makes itself. It is a check the tool agrees to ask, and a record
// it agrees to write. Mail OpenLine sends itself (src/channels/email-smtp.ts) is fully gated; this is the weaker path.
//
// Who may call: a per-integration API key, shown once when made (`pnpm staff gate-key add "n8n"`), stored only as a
// SHA-256 (the key is 32 random bytes, so a plain hash is enough; there is nothing to brute-force). Calls are rate
// limited per key, and failed attempts per address, so a leaked or guessed key can only do a little, and revoking it
// (`pnpm staff gate-key revoke "n8n"`) stops it at once. A key can check and record. It cannot approve, create consent,
// remove an opt-out or read anything back, so the worst a stolen key does is use up the daily caps.

import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { z } from "zod";
import { clientIp } from "./channels/web.ts";
import { normaliseEmail, normalisePhone, payloadHash, type Author, type OutboundRequest } from "./core/gate.ts";
import type { Runtime } from "./runtime.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class GateKeys {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS gate_keys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT);`);
  }
  /** Returns the key once. Only its hash is kept, so it can't be shown again. */
  add(name: string): string {
    const clean = name.trim();
    if (!/^[\w .-]{1,60}$/.test(clean)) throw new Error("Give the integration a short name (letters, numbers, spaces).");
    const key = "olg_" + randomBytes(32).toString("base64url");
    try {
      this.#db.prepare("INSERT INTO gate_keys (id, name, key_hash, created_at) VALUES (?,?,?,?)").run(randomBytes(6).toString("hex"), clean, sha256(key), new Date().toISOString());
    } catch {
      throw new Error(`There is already a key called "${clean}". Revoke it first, or choose another name.`);
    }
    return key;
  }
  /** The integration this key belongs to, or null (unknown or revoked). */
  verify(key: string): { name: string } | null {
    if (!/^olg_[A-Za-z0-9_-]{43}$/.test(key)) return null;
    const row = this.#db.prepare("SELECT id, name FROM gate_keys WHERE key_hash = ? AND revoked_at IS NULL").get(sha256(key)) as { id: string; name: string } | undefined;
    if (!row) return null;
    this.#db.prepare("UPDATE gate_keys SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    return { name: row.name };
  }
  revoke(name: string): boolean {
    return Number(this.#db.prepare("UPDATE gate_keys SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL").run(new Date().toISOString(), name.trim()).changes) > 0;
  }
  list(): { name: string; createdAt: string; revoked: boolean; lastUsedAt: string | null }[] {
    return (this.#db.prepare("SELECT name, created_at, revoked_at, last_used_at FROM gate_keys ORDER BY created_at").all() as globalThis.Record<string, string | null>[])
      .map((r) => ({ name: r.name!, createdAt: r.created_at!, revoked: !!r.revoked_at, lastUsedAt: r.last_used_at }));
  }
  close(): void { this.#db.close(); }
}

/** Hits per key in the last minute. In memory: it only has to last as long as the abuse would. */
class PerMinute {
  #hits = new Map<string, number[]>();
  readonly #now: () => number;
  constructor(now: () => number) { this.#now = now; }
  over(key: string, limit: number): boolean {
    const t = this.#now();
    const recent = (this.#hits.get(key) ?? []).filter((x) => t - x < 60_000);
    recent.push(t);
    this.#hits.set(key, recent);
    return recent.length > limit;
  }
}

const Base = z.object({
  channel: z.enum(["email", "sms", "call", "whatsapp"]),
  /** The email address or phone number it is going to. */
  to: z.string().trim().min(3).max(200),
  name: z.string().trim().max(100).optional(),
  recipientType: z.enum(["company", "individual", "unknown"]).optional(),
  kind: z.enum(["service", "marketing"]).default("marketing"),
  subject: z.string().trim().max(200).optional(),
  body: z.string().max(10_000),
  /** "ai" (default): the text is AI-written, so the AI disclosure and sign-off are added. "automation": plain software, such as a reminder. */
  author: z.enum(["ai", "automation"]).default("ai"),
});
const Check = Base;
const RecordBody = Base.extend({ checkedHash: z.string().length(64).optional(), externalId: z.string().max(200).optional() });

export const GATE_API_LIMITS = { perKeyPerMinute: 60, failuresPerAddressPerMinute: 10 };

export function gateApiRoutes(app: Hono, rt: Runtime, o: { keys: GateKeys; now?: () => number; limits?: typeof GATE_API_LIMITS }) {
  const lim = o.limits ?? GATE_API_LIMITS;
  const now = o.now ?? Date.now;
  const perKey = new PerMinute(now);
  const failures = new PerMinute(now);

  /** Resolves the Bearer key to an integration, or answers 401/429. */
  async function authenticate(c: import("hono").Context): Promise<{ name: string } | Response> {
    const ip = clientIp((n) => c.req.header(n));
    const given = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const who = given ? o.keys.verify(given) : null;
    if (!who) {
      if (failures.over("fail:" + ip, lim.failuresPerAddressPerMinute)) return c.json({ error: "rate_limited", message: "Too many wrong keys from this address." }, 429);
      return c.json({ error: "unauthorised", message: "Send your gate key as: Authorization: Bearer olg_..." }, 401);
    }
    if (perKey.over(who.name, lim.perKeyPerMinute)) return c.json({ error: "rate_limited", message: "Too many calls for this key. Try again in a minute." }, 429);
    return who;
  }

  /** The contact for this address. New addresses become contacts (with no consent: only the owner can add that). */
  async function contactFor(b: z.infer<typeof Base>) {
    const key = b.channel === "email" ? { email: normaliseEmail(b.to) } : { phone: normalisePhone(b.to) };
    if (b.channel === "email" ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(key.email!) : !/^\+\d{7,15}$/.test(key.phone!)) return null;
    return (await rt.store.customer(key)) ?? (await rt.store.createCustomer({ ...key, name: b.name, recipientType: b.recipientType ?? "unknown" }));
  }

  const request = (b: z.infer<typeof Base>, contactId: string, via: string): OutboundRequest => ({
    channel: b.channel, contactId, kind: b.kind, subject: b.subject, body: b.body, via,
    author: (b.author === "ai" ? { kind: "ai" } : { kind: "system" }) satisfies Author,
  });

  app.post("/gate/v1/check", async (c) => {
    const who = await authenticate(c);
    if (who instanceof Response) return who;
    const b = Check.safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json({ error: "invalid", message: "Send { channel, to, body } (see docs/gate-api.md)." }, 400);
    const contact = await contactFor(b.data);
    if (!contact) return c.json({ error: "invalid", message: `"to" isn't a valid ${b.data.channel === "email" ? "email address" : "phone number in +44... form"}.` }, 400);
    const req = request(b.data, contact.id, who.name);
    const d = await rt.gate.check(req);
    const hash = payloadHash({ channel: b.data.channel, address: d.address ?? "", subject: b.data.subject, body: d.body });
    const common = { kind: d.kind, to: d.address, subject: b.data.subject, text: d.body, hash, notes: d.notes };
    if (d.outcome === "block") return c.json({ verdict: "blocked", reasons: d.reasons, ...common });
    if (d.outcome === "allow") return c.json({ verdict: "allowed", reasons: [], ...common });
    // The business wants a person to read this first. It is queued exactly as the AI's own drafts are, and when a person
    // approves it OpenLine sends it itself, through the gate: so the tool must not send it. Asking twice reuses the draft.
    const existing = rt.store.listApprovals({ status: "pending", limit: 500 }).find((a) => a.contactId === contact.id && a.channel === b.data.channel && (a.subject ?? "") === (b.data.subject ?? "") && a.body.includes(b.data.body.trim()));
    const queued = existing ?? (await (async () => { const r = await rt.gate.propose(req); return r.status === "pending_approval" ? r.approval : null; })());
    if (!queued) return c.json({ verdict: "blocked", reasons: [{ code: "changed", message: "The rules changed while checking. Ask again." }], ...common });
    const where = rt.settings.env.PUBLIC_URL ? `${rt.settings.env.PUBLIC_URL.replace(/\/+$/, "")}/staff` : "/staff";
    return c.json({
      verdict: "needs_approval", reasons: [], approvalId: queued.id, approvalStatus: queued.status,
      howToApprove: `A person approves it in the staff workspace (${where}, Approvals). OpenLine then sends it itself: do not send it from your tool. Poll GET /gate/v1/approvals/${queued.id} for the result.`,
      ...common, text: queued.body, hash: queued.hash, // the text as queued: that is what the person approves
    });
  });

  /** Where an approval got to, for a tool waiting on a person. Status only: no text, no address. */
  app.get("/gate/v1/approvals/:id", async (c) => {
    const who = await authenticate(c);
    if (who instanceof Response) return who;
    const a = /^[A-Za-z0-9]{6,40}$/.test(c.req.param("id")) ? rt.store.getApproval(c.req.param("id")) : null;
    if (!a) return c.json({ error: "not_found" }, 404);
    // "approved_manual" means approved but OpenLine has no way to send on this channel: the tool sends the text itself, then records it.
    return c.json({ approvalId: a.id, status: a.status, sentByOpenline: a.status === "sent", sendItYourself: a.status === "approved_manual" });
  });

  app.post("/gate/v1/record", async (c) => {
    const who = await authenticate(c);
    if (who instanceof Response) return who;
    const b = RecordBody.safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json({ error: "invalid", message: "Send { channel, to, body } of what you sent (see docs/gate-api.md)." }, 400);
    const contact = await contactFor(b.data);
    if (!contact) return c.json({ error: "invalid", message: `"to" isn't a valid ${b.data.channel === "email" ? "email address" : "phone number in +44... form"}.` }, 400);
    const r = await rt.gate.recordExternal({ ...request(b.data, contact.id, who.name), checkedHash: b.data.checkedHash, externalId: b.data.externalId });
    return c.json({ recorded: true, compliant: r.compliant, reasons: r.reasons, notes: r.notes, hash: r.hash, kind: r.kind });
  });
}
