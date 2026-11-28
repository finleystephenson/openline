// The standalone gate endpoint: who may call it, what it answers, and how it limits abuse. No network.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Hono } from "hono";
import { GateKeys, gateApiRoutes } from "./gate-api.ts";
import { createRuntime } from "./runtime.ts";
import { loadSettings } from "./settings.ts";

let ip = 0;
function setup(o: { approval?: object; mailer?: (m: { text?: unknown }) => Promise<void>; limits?: { perKeyPerMinute: number; failuresPerAddressPerMinute: number } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "openline-gate-"));
  cpSync("src/example", dir, { recursive: true });
  const b = JSON.parse(readFileSync(join(dir, "business.example.json"), "utf8"));
  b.gate = { ...b.gate, approval: o.approval ?? { reply: "off", outreach: "off", call: "off" } };
  writeFileSync(join(dir, "business.json"), JSON.stringify(b));
  const rt = createRuntime(loadSettings({ DATABASE_PATH: ":memory:", BUSINESS_DIR: dir, ...(o.mailer ? { SMTP_HOST: "smtp.test", SMTP_USER: "desk@garage.test", SMTP_PASSWORD: "x" } : {}) }), { model: false, ...(o.mailer ? { mailer: { sendMail: async (m: { text?: unknown }) => { await o.mailer!(m); return {}; } } as never } : {}) });
  const dbPath = join(dir, "keys.db");
  const keys = new GateKeys(dbPath);
  const app = new Hono();
  gateApiRoutes(app, rt, { keys, limits: o.limits });
  const addr = `198.51.100.${++ip}`;
  const call = (path: string, body: unknown, key?: string) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": addr, ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
  return { rt, keys, call, dbPath, app };
}
const msg = { channel: "email", to: "Pat@Example.test", kind: "service", body: "Your van is ready." };

test("keys are random, shown once and stored only as a hash; a revoked key stops working", () => {
  const { keys, dbPath } = setup();
  const key = keys.add("n8n");
  assert.match(key, /^olg_[A-Za-z0-9_-]{43}$/);
  const stored = JSON.stringify(new DatabaseSync(dbPath).prepare("SELECT * FROM gate_keys").all());
  assert.ok(!stored.includes(key) && !stored.includes(key.slice(4)), "the key itself is not in the database");
  assert.deepEqual(keys.verify(key), { name: "n8n" });
  assert.equal(keys.verify(key.slice(0, -1) + "A"), null);
  assert.throws(() => keys.add("n8n"), /already/);
  assert.ok(keys.revoke("n8n"));
  assert.equal(keys.verify(key), null);
});

test("no key, a wrong key or a revoked key gets 401 and nothing is created", async () => {
  const { rt, keys, call } = setup();
  assert.equal((await call("/gate/v1/check", msg)).status, 401);
  assert.equal((await call("/gate/v1/check", msg, "olg_" + "a".repeat(43))).status, 401);
  const key = keys.add("make");
  keys.revoke("make");
  assert.equal((await call("/gate/v1/record", msg, key)).status, 401);
  assert.equal(await rt.store.customer({ email: "pat@example.test" }), null);
});

test("check: an allowed message comes back with the exact text to send; the hash links it to the record", async () => {
  const { rt, keys, call } = setup();
  const key = keys.add("n8n");
  const res = await call("/gate/v1/check", { ...msg, author: "automation" }, key);
  const j = await res.json() as { verdict: string; text: string; hash: string; to: string };
  // Service needs the contact to have written to us lately: they haven't, so it is treated as marketing and refused.
  assert.equal(j.verdict, "blocked");
  const pat = (await rt.store.customer({ email: "pat@example.test" }))!;
  rt.store.recordInbound(pat.id, "email");
  const ok = await (await call("/gate/v1/check", { ...msg, author: "automation" }, key)).json() as typeof j;
  assert.equal(ok.verdict, "allowed");
  assert.equal(ok.to, "pat@example.test");
  assert.equal(ok.text, "Your van is ready.");
  const ai = await (await call("/gate/v1/check", msg, key)).json() as typeof j;
  assert.match(ai.text, /AI assistant/i, "AI-written text gets the disclosure and the sign-off added; send THIS text");
  // record what was sent: compliant, linked by hash, counted, audited with the integration's name
  const rec = await (await call("/gate/v1/record", { ...msg, body: ai.text, checkedHash: ai.hash, externalId: "exec-42" }, key)).json() as { compliant: boolean; hash: string };
  assert.equal(rec.compliant, true);
  assert.equal(rec.hash, ai.hash);
  const log = rt.store.auditLog({ limit: 100 });
  assert.ok(log.some((e) => e.kind === "external_send" && e.actor === "ai:n8n" && (e.data as { externalId?: string }).externalId === "exec-42"));
  assert.ok(log.some((e) => e.kind === "release" && e.channel === "email"), "counts toward the daily caps");
});

test("check blocks: opted-out contact, marketing with no consent, bad address; approval-required is a no", async () => {
  const { rt, keys, call } = setup();
  const key = keys.add("n8n");
  await call("/gate/v1/check", msg, key); // makes the contact
  const pat = (await rt.store.customer({ email: "pat@example.test" }))!;
  rt.store.recordInbound(pat.id, "email");
  rt.gate.optOut({ contactId: pat.id, reason: "asked", source: "test" });
  const r = await (await call("/gate/v1/check", msg, key)).json() as { verdict: string; reasons: { code: string }[]; approvalId?: string; howToApprove?: string; text?: string };
  assert.equal(r.verdict, "blocked");
  assert.ok(r.reasons.some((x) => x.code === "suppressed"));
  const mk = await (await call("/gate/v1/check", { channel: "email", to: "new@example.test", kind: "marketing", body: "Offer" }, key)).json() as typeof r;
  assert.ok(mk.reasons.some((x) => x.code === "no_consent"), "an API key can't create consent");
  assert.equal((await call("/gate/v1/check", { channel: "email", to: "not an address", body: "x" }, key)).status, 400);
  assert.equal((await call("/gate/v1/check", { channel: "fax", to: "a@b.test", body: "x" }, key)).status, 400);
});

test("needs_approval is its own answer: queued as a draft with an id, reused on a repeat, approved by a person, then sent by OpenLine", async () => {
  const sent: string[] = [];
  const strict = setup({ approval: { reply: "required", outreach: "required", call: "required" }, mailer: async (m) => { sent.push(String(m.text)); } });
  const key = strict.keys.add("n8n");
  const pat = await strict.rt.store.createCustomer({ email: "pat@example.test", recipientType: "individual" });
  strict.rt.store.recordInbound(pat.id, "email");
  const a = await (await strict.call("/gate/v1/check", msg, key)).json() as { verdict: string; approvalId: string; approvalStatus: string; howToApprove: string; text: string; reasons: unknown[] };
  assert.equal(a.verdict, "needs_approval");
  assert.equal(a.approvalStatus, "pending");
  assert.match(a.howToApprove, /staff workspace.*do not send it from your tool/is);
  assert.deepEqual(a.reasons, []);
  assert.equal(strict.rt.store.getApproval(a.approvalId)?.status, "pending");
  const again = await (await strict.call("/gate/v1/check", msg, key)).json() as typeof a;
  assert.equal(again.approvalId, a.approvalId, "asking twice doesn't pile up drafts");
  assert.equal(strict.rt.store.listApprovals({ status: "pending" }).length, 1);
  const status = async (id: string) => (await strict.app.request("/gate/v1/approvals/" + id, { headers: { authorization: `Bearer ${key}`, "x-forwarded-for": "198.51.100.250" } })).json() as Promise<{ status: string; sentByOpenline: boolean }>;
  assert.equal((await status(a.approvalId)).status, "pending");
  // A person approves exactly that text; OpenLine sends it itself.
  const draft = strict.rt.store.getApproval(a.approvalId)!;
  await strict.rt.gate.approve(draft.id, { kind: "staff", id: "staff:sam", name: "Sam" }, draft.hash);
  assert.deepEqual(await status(a.approvalId), { approvalId: a.approvalId, status: "sent", sentByOpenline: true, sendItYourself: false });
  assert.equal(sent.length, 1);
  // Unknown ids and no key are refused.
  assert.equal((await strict.app.request("/gate/v1/approvals/nope", { headers: { authorization: `Bearer ${key}` } })).status, 404);
  assert.equal((await strict.app.request("/gate/v1/approvals/" + a.approvalId)).status, 401);
});

test("record flags a send that broke the rules, and says so in the audit log", async () => {
  const { rt, keys, call } = setup();
  const key = keys.add("make");
  const pat = await rt.store.createCustomer({ email: "pat@example.test", recipientType: "individual" });
  rt.gate.optOut({ contactId: pat.id, reason: "asked", source: "test" });
  const rec = await (await call("/gate/v1/record", msg, key)).json() as { compliant: boolean; reasons: { code: string }[] };
  assert.equal(rec.compliant, false);
  assert.ok(rec.reasons.some((x) => x.code === "suppressed"));
  assert.ok(rt.store.auditLog({ limit: 50 }).some((e) => e.kind === "external_send" && (e.data as { compliant: boolean }).compliant === false));
});

test("rate limits: calls per key per minute, and wrong keys per address", async () => {
  const { keys, call } = setup({ limits: { perKeyPerMinute: 3, failuresPerAddressPerMinute: 4 } });
  const key = keys.add("n8n");
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) codes.push((await call("/gate/v1/check", msg, key)).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  const wrong: number[] = [];
  for (let i = 0; i < 6; i++) wrong.push((await call("/gate/v1/check", msg, "olg_" + "b".repeat(43))).status);
  assert.deepEqual(wrong, [401, 401, 401, 401, 429, 429]);
});

test("a gate key opens nothing else: no staff workspace, no approvals", async () => {
  const { rt, keys } = setup();
  const key = keys.add("n8n");
  const app = new Hono();
  const { staffRoutes } = await import("./staff/routes.ts");
  const { StaffAuth } = await import("./staff/auth.ts");
  staffRoutes(app, rt, { auth: new StaffAuth(":memory:") });
  const r = await app.request("/staff/api/approvals", { headers: { authorization: `Bearer ${key}` } });
  assert.ok([401, 403].includes(r.status));
});
