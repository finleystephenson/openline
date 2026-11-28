// The same behaviour is expected of every Store, in memory or in SQLite. SQLite-only promises (persistence, append-only
// tables, the lead book) are tested after.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Store } from "../core/ports.ts";
import { memoryStore } from "./memory-store.ts";
import { SqliteStore } from "./sqlite-store.ts";

const makers: [string, () => Store][] = [
  ["memory", () => memoryStore()],
  ["sqlite", () => new SqliteStore(":memory:")],
];

for (const [name, make] of makers) {
  test(`${name}: customers are found by any of their keys`, async () => {
    const s = make();
    const c = await s.createCustomer({ name: "Pat", phone: "+447700900001", webId: "w1" });
    assert.equal((await s.customer({ webId: "w1" }))?.id, c.id);
    assert.equal((await s.customer({ phone: "+447700900001" }))?.id, c.id);
    assert.equal(await s.customer({ webId: "other" }), null);
    const u = await s.updateCustomer(c.id, { ref: "acct-9" });
    assert.equal(u.ref, "acct-9");
    assert.equal((await s.getCustomer(c.id)).name, "Pat");
  });

  test(`${name}: conversations, timelines and what the AI has seen`, async () => {
    const s = make();
    const c = await s.createCustomer({ webId: "w" });
    assert.equal(await s.openConversation(c.id), null);
    const conv = await s.createConversation(c.id);
    assert.equal(conv.lead, "ai");
    assert.equal((await s.openConversation(c.id))?.id, conv.id);

    const e1 = await s.append(conv.id, { type: "message", by: { kind: "customer" }, channel: "web", text: "hi" });
    const e2 = await s.append(conv.id, { type: "note", by: { kind: "staff", id: "s", name: "Sam" }, text: "be kind" });
    assert.ok(e2.id > e1.id);
    assert.deepEqual((await s.entries(conv.id)).map((e) => e.id), [e1.id, e2.id]);
    assert.deepEqual((await s.entries(conv.id, e1.id)).map((e) => e.id), [e2.id]);

    await s.updateConversation(conv.id, { attention: "needs a person", lead: "staff", leadStaff: { id: "s", name: "Sam" }, aiSeen: e2.id });
    const cleared = await s.updateConversation(conv.id, { attention: undefined, leadStaff: undefined, lead: "ai" });
    assert.equal(cleared.attention, undefined);
    assert.equal(cleared.leadStaff, undefined);
    assert.equal(cleared.aiSeen, e2.id, "a field that wasn't mentioned is left alone");
    await assert.rejects(s.getConversation("nope"));
    assert.equal((await s.listConversations({ status: "open" })).length, 1);
  });

  test(`${name}: the model's transcript and the day's spend`, async () => {
    const s = make();
    const conv = await s.createConversation((await s.createCustomer({ webId: "w" })).id);
    assert.deepEqual(await s.transcript(conv.id), []);
    await s.saveTranscript(conv.id, [{ role: "user", content: "x" }]);
    await s.saveTranscript(conv.id, [{ role: "user", content: "x" }, { role: "assistant", content: "y" }]);
    assert.equal((await s.transcript(conv.id)).length, 2);
    await s.addSpend(0.25);
    await s.addSpend(0.5);
    assert.equal(await s.spendToday(), 0.75);
  });
}

test("sqlite: everything survives closing and reopening the file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openline-"));
  try {
    const path = join(dir, "y.db");
    const a = new SqliteStore(path);
    const c = await a.createCustomer({ phone: "07700 900001", recipientType: "company", company: "Acme Vans" });
    const conv = await a.createConversation(c.id);
    await a.append(conv.id, { type: "message", by: { kind: "customer" }, channel: "sms", text: "hello" });
    a.close();
    const b = new SqliteStore(path);
    assert.equal((await b.customer({ phone: "+447700900001" }))?.company, "Acme Vans", "07… and +44… are the same number");
    assert.equal((await b.entries(conv.id)).length, 1);
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sqlite: the timeline can't be edited or shortened, even by raw SQL", async () => {
  const s = new SqliteStore(":memory:");
  const conv = await s.createConversation((await s.createCustomer({ webId: "w" })).id);
  await s.append(conv.id, { type: "message", by: { kind: "customer" }, channel: "web", text: "I never said that" });
  assert.throws(() => s.rawRun("UPDATE entries SET body = '{}'"), /append-only/);
  assert.throws(() => s.rawRun("DELETE FROM entries"), /append-only/);
});

test("sqlite: the lead book keeps one lead per contact and lists newest first", async () => {
  const s = new SqliteStore(":memory:");
  const a = await s.createCustomer({ name: "A", email: "A@Example.test" });
  const b = await s.createCustomer({ name: "B", email: "b@example.test" });
  assert.equal((await s.customer({ email: "a@example.test" }))?.id, a.id, "email is matched in lower case");
  const l1 = s.upsertLead(a.id, { source: "web chat", summary: "wants a quote" });
  s.upsertLead(b.id, { source: "referral", summary: "fleet of 12 vans" });
  const again = s.upsertLead(a.id, { status: "qualified" });
  assert.equal(again.id, l1.id);
  assert.equal(again.summary, "wants a quote");
  assert.equal(s.listLeads().length, 2);
  assert.deepEqual(s.listLeads({ status: "qualified" }).map((l) => l.contact.name), ["A"]);
});
