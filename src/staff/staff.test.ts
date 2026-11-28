// The staff workspace: signing in, the security list from docs/staff.md, and the approve / reject / take-over flows.
// Each test builds its own runtime on an in-memory database, so nothing here touches a real file or a real phone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Hono } from "hono";
import { webRoutes } from "../channels/web.ts";
import { createRuntime } from "../runtime.ts";
import { loadSettings } from "../settings.ts";
import { StaffAuth, newCode } from "./auth.ts";
import { staffRoutes } from "./routes.ts";
import { seedDemo } from "./seed.ts";

let ipN = 0;
function setup(o: { now?: () => number } = {}) {
  const rt = createRuntime(loadSettings({ DATABASE_PATH: ":memory:", BUSINESS_DIR: "src/example", ANTHROPIC_API_KEY: "sk-test-not-a-real-key" }), { model: false });
  const auth = new StaffAuth(":memory:", o.now);
  const sam = auth.add("Sam");
  const codes: { name: string; code: string }[] = [];
  const app = new Hono();
  staffRoutes(app, rt, { auth, deliverCode: (name, code) => codes.push({ name, code }) });
  const ip = `203.0.113.${++ipN}`; // each test its own address, so the sign-in rate limits don't leak between tests
  const session = (id = sam.id) => {
    const s = auth.startSession(id);
    return { cookie: `ol_staff=${s.token}`, csrf: s.csrf, token: s.token };
  };
  const get = (path: string, cookie?: string) => app.request(path, { headers: { ...(cookie ? { cookie } : {}), "x-forwarded-for": ip } });
  const post = (path: string, body: unknown, h: Record<string, string> = {}) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", "x-forwarded-for": ip, ...h }, body: JSON.stringify(body) });
  const as = (s: { cookie: string; csrf: string }) => (path: string, body: unknown = {}) => post(path, body, { cookie: s.cookie, "x-csrf-token": s.csrf });
  return { rt, auth, app, sam, codes, session, get, post, as };
}

async function seeded() {
  const t = setup();
  assert.equal(await seedDemo(t.rt, t.auth), true);
  const s = t.session();
  const inbox = async (view: string) => (await (await t.get(`/staff/api/inbox?view=${view}`, s.cookie)).json()) as any;
  const rachel = (await inbox("approval")).rows.find((r: any) => r.name === "Rachel Okafor");
  const conv = (await (await t.get(`/staff/api/conversations/${rachel.id}`, s.cookie)).json()) as any;
  const draft = conv.items.find((i: any) => i.type === "draft").draft;
  return { ...t, s, inbox, rachel, conv, draft, act: t.as(s) };
}

const staffActions = (rt: ReturnType<typeof setup>["rt"]) => rt.store.auditLog({ limit: 500 }).filter((e) => e.kind === "staff_action").map((e) => e.data as any);

// ---------------------------------------------------------------- signing in (security 6, 11)

test("a sign-in code is long, random, single-use, expires, and dies after five wrong tries", async () => {
  let now = Date.parse("2026-11-26T10:00:00Z");
  const t = setup({ now: () => now });
  assert.match(newCode(), /^[0-9A-HJKMNP-TV-Z]{10}$/);
  assert.notEqual(newCode(), newCode());

  assert.equal((await t.post("/staff/api/sign-in/code/new", { name: "sam" })).status, 200);
  const { code } = t.codes.at(-1)!;
  const ok = await t.post("/staff/api/sign-in/code", { name: "Sam", code: code.toLowerCase().replace(/(.{5})/, "$1-") });
  assert.equal(ok.status, 200, "case and dashes don't matter");
  const cookie = ok.headers.get("set-cookie")!;
  assert.match(cookie, /ol_staff=[\w-]{40,}/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await t.post("/staff/api/sign-in/code", { name: "Sam", code })).status, 401, "used once already");

  await t.post("/staff/api/sign-in/code/new", { name: "Sam" });
  const second = t.codes.at(-1)!.code;
  for (let i = 0; i < 5; i++) assert.equal((await t.post("/staff/api/sign-in/code", { name: "Sam", code: "AAAAAAAAAA" })).status, 401);
  assert.equal((await t.post("/staff/api/sign-in/code", { name: "Sam", code: second })).status, 401, "five wrong tries kill the code");

  await t.post("/staff/api/sign-in/code/new", { name: "Sam" });
  now += 11 * 60_000;
  assert.equal((await t.post("/staff/api/sign-in/code", { name: "Sam", code: t.codes.at(-1)!.code })).status, 401, "expired after ten minutes");
});

test("asking for a code for someone who isn't staff looks the same and makes no code; requests are rate-limited", async () => {
  const t = setup();
  const r = await t.post("/staff/api/sign-in/code/new", { name: "Mallory" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(t.codes.length, 0);
  t.auth.add("Robin"); // its own name, because the per-name limit is kept for the whole process
  let last = 200;
  for (let i = 0; i < 12; i++) last = (await t.post("/staff/api/sign-in/code/new", { name: "Robin" })).status;
  assert.equal(last, 429);
});

test("passwords are scrypt-hashed, checked in constant time, and at least 12 characters", async () => {
  const t = setup();
  assert.throws(() => t.auth.setPassword(t.sam.id, "short"), /12 characters/);
  t.auth.setPassword(t.sam.id, "correct horse battery");
  assert.equal((await t.post("/staff/api/sign-in/password", { name: "Sam", password: "wrong password!!" })).status, 401);
  assert.equal((await t.post("/staff/api/sign-in/password", { name: "Nobody", password: "correct horse battery" })).status, 401);
  const ok = await t.post("/staff/api/sign-in/password", { name: "sam", password: "correct horse battery" });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie")!, /HttpOnly/);
});

test("the session cookie is Secure everywhere except plain http on localhost", async () => {
  const t = setup();
  await t.post("/staff/api/sign-in/code/new", { name: "Sam" });
  const r = await t.app.request("https://staff.example.test/staff/api/sign-in/code", {
    method: "POST", headers: { "content-type": "application/json", origin: "https://staff.example.test", "x-forwarded-for": "198.51.100.9" }, body: JSON.stringify({ name: "Sam", code: t.codes.at(-1)!.code }),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie")!, /Secure/);
});

test("there is no sign-up or admin route, and nobody can make themselves staff", async () => {
  const t = setup();
  for (const p of ["/staff/api/staff", "/staff/api/sign-up", "/staff/api/admin"]) assert.notEqual((await t.post(p, { name: "Mallory", admin: true })).status, 200, p);
  assert.equal((await t.get("/admin")).status, 404);
  assert.deepEqual(t.auth.list().map((s) => s.name), ["Sam"]);
});

test("sessions expire, and signing out ends them", async () => {
  let now = Date.parse("2026-11-26T10:00:00Z");
  const t = setup({ now: () => now });
  const s = t.session();
  assert.equal((await t.get("/staff/api/me", s.cookie)).status, 200);
  assert.equal((await t.as(s)("/staff/api/sign-out")).status, 200);
  assert.equal((await t.get("/staff/api/me", s.cookie)).status, 401);
  const s2 = t.session();
  now += 8 * 86_400_000;
  assert.equal((await t.get("/staff/api/me", s2.cookie)).status, 401);
});

// ---------------------------------------------------------------- unprotected routes (security 2, 3)

test("every workspace API needs a session", async () => {
  const t = setup();
  for (const p of ["/staff/api/me", "/staff/api/inbox", "/staff/api/conversations/V0", "/staff/api/leads/C0", "/staff/api/stream"]) assert.equal((await t.get(p)).status, 401, p);
  for (const p of ["/staff/api/approvals/A0/approve", "/staff/api/conversations/V0/take-over", "/staff/api/sign-out"]) assert.equal((await t.post(p, {})).status, 401, p);
  assert.equal((await t.get("/staff/api/me", "ol_staff=made-up-token")).status, 401);
});

// ---------------------------------------------------------------- CSRF

test("every action needs the session's CSRF token, JSON, and the same origin", async () => {
  const { s, post, draft, rt, auth } = await seeded();
  const url = `/staff/api/approvals/${draft.id}/approve`;
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie })).status, 403, "no token");
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie, "x-csrf-token": "x".repeat(43) })).status, 403, "wrong token");
  const other = auth.startSession(auth.list()[0].id);
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie, "x-csrf-token": other.csrf })).status, 403, "another session's token");
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie, "x-csrf-token": s.csrf, origin: "https://evil.example" })).status, 403, "cross-site origin");
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie, "x-csrf-token": s.csrf, "sec-fetch-site": "cross-site" })).status, 403, "cross-site fetch");
  assert.equal((await post(url, { hash: draft.hash }, { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "text/plain" })).status, 403, "a plain form post");
  assert.equal((await post("/staff/api/sign-in/code/new", { name: "Sam" }, { origin: "https://evil.example" })).status, 403, "sign-in from another site");
  assert.equal(rt.store.getApproval(draft.id)!.status, "pending");
});

// ---------------------------------------------------------------- approve through the gate (security 5 in the brief)

test("approving uses the gate's payload-hash claim: a changed message isn't sent, and an approval works once", async () => {
  const { act, draft, rt } = await seeded();
  const wrong = await act(`/staff/api/approvals/${draft.id}/approve`, { hash: "0".repeat(64) });
  assert.equal(wrong.status, 409);
  assert.equal(((await wrong.json()) as any).error, "hash_mismatch");
  assert.equal(rt.store.getApproval(draft.id)!.status, "pending");
  assert.ok(rt.store.auditLog({ limit: 100 }).some((e) => e.kind === "approve_refused" && e.approvalId === draft.id));

  const ok = await act(`/staff/api/approvals/${draft.id}/approve`, { hash: draft.hash, staff: "Priya Shah" });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as any).status, "approved_manual", "texting isn't connected in tests, so the gate hands the text back");
  const a = rt.store.getApproval(draft.id)!;
  assert.equal(a.status, "approved_manual");
  assert.match(a.decidedBy!, /^staff:sam-/, "who approved comes from the session, not the request body");
  assert.equal((await act(`/staff/api/approvals/${draft.id}/approve`, { hash: draft.hash })).status, 409, "single use");
  assert.ok(rt.store.auditLog({ limit: 100 }).some((e) => e.kind === "release" && e.approvalId === draft.id && e.actor === a.decidedBy));
  assert.deepEqual(staffActions(rt).filter((d) => d.action === "approve").map((d) => d.name), ["Sam"]);
});

test("the gate's checks are shown with the draft, and re-run at approval (an opt-out in between blocks it)", async () => {
  const { act, draft, rt, rachel, get, s } = await seeded();
  assert.deepEqual(draft.checks.map((c: any) => c.ok), draft.checks.map(() => true));
  assert.ok(draft.checks.some((c: any) => c.label === "Not opted out"));
  rt.gate.optOut({ contactId: rt.store.getApproval(draft.id)!.contactId, reason: "texted STOP", source: "sms" });
  const view = (await (await get(`/staff/api/conversations/${rachel.id}`, s.cookie)).json()) as any;
  assert.ok(view.items.find((i: any) => i.type === "draft").draft.checks.some((c: any) => !c.ok && c.label === "Opted out"));
  const r = (await (await act(`/staff/api/approvals/${draft.id}/approve`, { hash: draft.hash })).json()) as any;
  assert.equal(r.status, "blocked");
  assert.equal(rt.store.getApproval(draft.id)!.status, "blocked");
});

test("rejecting needs a one-line reason, which is kept for learning and audited with the person's name", async () => {
  const { act, draft, rt } = await seeded();
  assert.equal((await act(`/staff/api/approvals/${draft.id}/reject`, { reason: "" })).status, 400);
  assert.equal((await act(`/staff/api/approvals/${draft.id}/reject`, { reason: "Don't quote prices by text" })).status, 200);
  assert.equal(rt.store.getApproval(draft.id)!.status, "rejected");
  assert.equal(rt.store.rejections()[0].reason, "Don't quote prices by text");
  assert.ok(rt.store.auditLog({ limit: 100 }).some((e) => e.kind === "rejected" && e.approvalId === draft.id && e.actor.startsWith("staff:sam-")));
  assert.deepEqual(staffActions(rt).filter((d) => d.action === "reject").map((d) => [d.name, d.reason]), [["Sam", "Don't quote prices by text"]]);
  assert.equal(rt.store.verifyAudit(), null, "the audit chain is intact");
});

test("an edit rejects the draft with the new text as the reason and sends the edit as the person's own message", async () => {
  const { act, draft, rt, rachel } = await seeded();
  const r = await act(`/staff/api/approvals/${draft.id}/edit`, { body: "You're booked in for Thursday at 10am. We'll price it once we've had a look.", hash: draft.hash });
  assert.equal(r.status, 200);
  assert.match(rt.store.getApproval(draft.id)!.reason!, /^Edited before sending\. Sent instead: You're booked in/);
  const mine = rt.store.listApprovals({ limit: 50 }).find((a) => a.author.kind === "staff")!;
  assert.match(mine.body, /price it once/);
  const last = (await rt.store.entries(rachel.id)).at(-1)!;
  assert.ok(last.type === "message" && last.by.kind === "staff" && last.by.name === "Sam");
  assert.deepEqual(staffActions(rt).filter((d) => d.action === "edit").map((d) => d.name), ["Sam"]);
});

// ---------------------------------------------------------------- take over and hand back

test("take over pauses the AI and gives the composer to that person; hand back returns it; both audited by name", async () => {
  const { act, rt, inbox } = await seeded();
  const owen = (await inbox("ai")).rows.find((r: any) => r.name === "Owen Davies");
  assert.equal((await act(`/staff/api/conversations/${owen.id}/reply`, { text: "Hi" })).status, 409, "not until you take over");
  assert.equal((await act(`/staff/api/conversations/${owen.id}/take-over`)).status, 200);
  const conv = await rt.store.getConversation(owen.id);
  assert.equal(conv.lead, "staff");
  assert.equal(conv.leadStaff?.name, "Sam");
  assert.equal((await inbox("person")).rows.some((r: any) => r.id === owen.id && r.handler.name === "Sam"), true);

  const reply = await act(`/staff/api/conversations/${owen.id}/reply`, { text: "See you Tuesday, Owen." });
  assert.equal(reply.status, 200);
  assert.equal(((await reply.json()) as any).status, "approved_manual", "email isn't connected in tests");

  assert.equal((await act(`/staff/api/conversations/${owen.id}/hand-back`, { note: "He's booked for Tuesday." })).status, 200);
  assert.equal((await rt.store.getConversation(owen.id)).lead, "ai");
  const log = rt.store.auditLog({ limit: 200 });
  assert.ok(log.some((e) => e.kind === "takeover" && (e.data as any).name === "Sam"));
  assert.ok(log.some((e) => e.kind === "hand_back" && (e.data as any).name === "Sam"));
});

test("a reply from someone who isn't leading the conversation is refused", async () => {
  const { rt, inbox, auth, app, act } = await seeded();
  const owen = (await inbox("ai")).rows.find((r: any) => r.name === "Owen Davies");
  await act(`/staff/api/conversations/${owen.id}/take-over`);
  const ps = auth.startSession(auth.byName("Priya Shah")!.id);
  const r = await app.request(`/staff/api/conversations/${owen.id}/reply`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", cookie: `ol_staff=${ps.token}`, "x-csrf-token": ps.csrf }, body: JSON.stringify({ text: "Hello" }) });
  assert.equal(r.status, 409);
  assert.equal((await rt.store.entries(owen.id)).filter((e) => e.type === "message" && e.by.kind === "staff").length, 0);
});

// ---------------------------------------------------------------- IDOR (security 2)

test("made-up or swapped ids get a plain 404, never someone else's data", async () => {
  const { get, s, act, draft, rachel, rt, inbox } = await seeded();
  for (const p of [`/staff/api/conversations/V${"0".repeat(16)}`, `/staff/api/conversations/${draft.id}`, "/staff/api/conversations/..%2F..%2Fetc", `/staff/api/leads/${rachel.id}`, "/staff/api/leads/C'%20OR%201=1"]) {
    assert.equal((await get(p, s.cookie)).status, 404, p);
  }
  assert.equal((await act(`/staff/api/approvals/A${"0".repeat(16)}/approve`, { hash: draft.hash })).status, 404);
  // An action id from one conversation can't be decided through another.
  const grace = (await inbox("ai")).rows.find((r: any) => r.name === "Grace Lin");
  assert.equal((await act(`/staff/api/conversations/${rachel.id}/actions/seed-grace-mot`, { approved: true })).status, 404);
  assert.equal((await rt.store.entries(grace.id)).some((e) => e.type === "decision"), false);
});

// ---------------------------------------------------------------- XSS and secrets (security 1, 4)

test("hostile text comes back as data, and the page can't run inline script", async () => {
  const t = setup();
  const s = t.session();
  const evil = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
  const c = await t.rt.store.createCustomer({ name: evil, phone: "07700 900999" });
  const v = await t.rt.store.createConversation(c.id);
  await t.rt.store.append(v.id, { type: "message", by: { kind: "customer" }, channel: "sms", text: evil });
  const r = await t.get(`/staff/api/conversations/${v.id}`, s.cookie);
  assert.match(r.headers.get("content-type")!, /application\/json/);
  const j = (await r.json()) as any;
  assert.equal(j.contact.name, evil, "stored and returned exactly, as a string");

  const page = await t.get("/staff");
  const csp = page.headers.get("content-security-policy")!;
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
  const html = await page.text();
  assert.doesNotMatch(html, /<script>(?!<\/script>)|<script(?![^>]*src=)[^>]*>/, "no inline script in the page");
  // The rule for the browser code: text only ever goes in through textContent.
  const js = readFileSync("public/staff.js", "utf8").replace(/^\s*\/\/.*$/gm, "");
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"]) assert.ok(!js.includes(bad), bad);
  // No browser dialogs either: every question is asked inline, in the workspace.
  for (const bad of ["prompt(", "alert(", "confirm("]) assert.ok(!js.includes(bad), bad);
});

test("nothing secret reaches the browser: no keys, password hashes, tokens or other sessions", async () => {
  const { get, s, rt, auth, rachel, inbox } = await seeded();
  auth.setPassword(auth.list()[1].id, "priya's long password");
  const other = auth.startSession(auth.list()[1].id);
  const bodies = [
    await (await get("/staff/api/me", s.cookie)).text(),
    JSON.stringify(await inbox("approval")), JSON.stringify(await inbox("leads")),
    await (await get(`/staff/api/conversations/${rachel.id}`, s.cookie)).text(),
    await (await get("/staff", s.cookie)).text(), await (await get("/staff/app.js")).text(),
  ].join("\n");
  for (const secret of ["sk-test-not-a-real-key", "scrypt$", s.token, other.token, other.csrf]) assert.ok(!bodies.includes(secret), secret);
  assert.equal(rt.settings.env.ANTHROPIC_API_KEY, "sk-test-not-a-real-key");
});

// ---------------------------------------------------------------- views and demo data

test("the demo business opens onto a believable workspace, and seeding never runs twice", async () => {
  const { inbox, rt, auth } = await seeded();
  const counts = (await inbox("approval")).counts;
  assert.deepEqual(counts, { approval: 2, waiting: 1, person: 1, ai: 4, done: 1, leads: 2 });
  const person = (await inbox("person")).rows[0];
  assert.equal(person.handler.name, "Priya Shah");
  const channels = new Set([...(await inbox("ai")).rows, ...(await inbox("approval")).rows, ...(await inbox("person")).rows, ...(await inbox("waiting")).rows].map((r: any) => r.channel));
  for (const c of ["sms", "email", "call", "chat", "agent"]) assert.ok(channels.has(c), c);
  const leads = (await inbox("leads")).rows;
  assert.equal(leads.length, 2);
  assert.equal(await seedDemo(rt, auth), false);
});

test("a lead shows the prospect, why, the sources, drafts and follow-up dates", async () => {
  const { inbox, get, s } = await seeded();
  const leads = (await inbox("leads")).rows;
  const helen = (await (await get(`/staff/api/leads/${leads.find((l: any) => l.name === "Helen Marsh").id}`, s.cookie)).json()) as any;
  assert.equal(helen.contact.company, "Coastline Couriers Ltd");
  assert.ok(helen.lead.sources.length >= 3);
  assert.match(helen.lead.summary, /depot/);
  assert.equal(helen.drafts[0].status, "pending");
  assert.match(helen.drafts[0].body, /To stop hearing from us, reply STOP\.$/, "the gate added the opt-out line before anyone saw it");
  const marcus = (await (await get(`/staff/api/leads/${leads.find((l: any) => l.name === "Marcus Bell").id}`, s.cookie)).json()) as any;
  assert.equal(marcus.followUps.length, 1);
  assert.match(marcus.followUps[0].on, /^\d{4}-\d{2}-\d{2}$/);
});

// ---------------------------------------------------------------- website chat takeover

test("a website visitor sees a staff reply in their open chat, labelled as a person, and the AI again after hand-back", async () => {
  const t = setup();
  webRoutes(t.app, t.rt);
  const act = t.as(t.session());
  const webId = crypto.randomUUID();
  const { customer, conversation: conv } = await t.rt.openline.open({ webId });
  t.rt.store.recordInbound(customer.id, "web");
  await t.rt.store.append(conv.id, { type: "message", by: { kind: "customer" }, channel: "web", text: "Can someone ring me about a courtesy car?" });
  await t.rt.store.append(conv.id, { type: "message", by: { kind: "ai" }, channel: "web", text: "I'll ask the team." });
  const hist = async (after = 0, id: string = webId) => (await (await t.app.request(`/api/chat/history?webId=${id}&after=${after}`)).json()) as any;

  const first = await hist();
  assert.deepEqual(first.items.map((i: any) => i.kind), ["customer", "ai"]);
  assert.equal(first.lead, "ai");

  await act(`/staff/api/conversations/${conv.id}/take-over`);
  const r = await act(`/staff/api/conversations/${conv.id}/reply`, { text: "Hi, it's Sam. I can ring you at 3pm." });
  assert.equal(((await r.json()) as any).status, "chat", "it goes to their chat, not to a phone");
  const next = await hist(first.last);
  assert.deepEqual(next.items.map((i: any) => [i.kind, i.from]), [["joined", "Sam from Harbour Garage"], ["staff", "Sam from Harbour Garage"]]);
  assert.equal(next.items[1].text, "Hi, it's Sam. I can ring you at 3pm.");
  assert.equal(next.lead, "staff");

  // The visitor answers while a person leads: no AI turn, no error, and the page is told a person is answering.
  const sse = await (await t.app.request("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ webId, text: "3pm is perfect" }) })).text();
  assert.match(sse, /"lead":"staff"/);
  assert.doesNotMatch(sse, /event: error/);

  await act(`/staff/api/conversations/${conv.id}/hand-back`, { note: "Private: he wants the small car" });
  const back = await hist(next.last);
  assert.deepEqual(back.items.map((i: any) => i.kind), ["customer", "left"], "the private note is never shown");
  assert.equal(back.lead, "ai");

  // Another visitor sees nothing, and only a real chat id is accepted.
  assert.deepEqual((await hist(0, crypto.randomUUID())).items, []);
  assert.equal((await t.app.request("/api/chat/history?webId=1%20OR%201")).status, 400);
});
