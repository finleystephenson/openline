// Inbound texts end to end through the inbox, with a stand-in model and a recording transport: Twilio retries,
// quick texts in a row, and a restart in the middle of a turn or just after the reply went out.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Hono } from "hono";
import type { ModelProvider } from "../core/ports.ts";
import { createRuntime } from "../runtime.ts";
import { loadSettings } from "../settings.ts";
import { handleText, smsRoutes } from "./sms.ts";

const CUSTOMER = "+447700900021";
const TWILIO = { TWILIO_ACCOUNT_SID: "AC_test", TWILIO_AUTH_TOKEN: "test-token", TWILIO_NUMBER: "+447700900000", PUBLIC_URL: "https://desk.test" };

/** A model that records what it was shown. `hang` makes it never answer: the process "dies" mid-turn. */
function model(o: { hang?: boolean } = {}) {
  const inputs: string[] = [];
  const m: ModelProvider = {
    name: "stub",
    async step(req) {
      inputs.push(req.input.map((i) => (i.kind === "text" ? i.text : "")).join("\n"));
      if (o.hang) await new Promise(() => {});
      return { transcript: [], text: "We're open 8 till 12 on Saturday.", calls: [], stop: "done", costUsd: 0 };
    },
  };
  return { m, inputs };
}

function runtime(o: { db?: string; batchMs?: number; hang?: boolean; env?: Record<string, string> } = {}) {
  const sent: { to: string; body: string }[] = [];
  const { m, inputs } = model({ hang: o.hang });
  const rt = createRuntime(
    loadSettings({ DATABASE_PATH: o.db ?? ":memory:", BUSINESS_DIR: "src/example", OPENLINE_BATCH_MS: String(o.batchMs ?? 0), ...o.env }),
    { models: { default: m }, transports: { sms: async (x) => (sent.push({ to: x.to, body: x.body }), { ok: true }) } },
  );
  const toCustomer = () => sent.filter((s) => s.to === CUSTOMER);
  return { rt, sent, inputs, toCustomer };
}

const customerTexts = async (rt: ReturnType<typeof runtime>["rt"]) => {
  const c = await rt.store.customer({ phone: CUSTOMER });
  const conv = c && (await rt.store.openConversation(c.id));
  return conv ? (await rt.store.entries(conv.id)).filter((e) => e.type === "message" && e.by.kind === "customer").map((e) => (e.type === "message" ? e.text : "")) : [];
};

const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 5));
};

test("Twilio retrying a webhook (same MessageSid) gets one reply, not two", async () => {
  const { rt, inputs, toCustomer } = runtime({ env: TWILIO });
  const app = new Hono();
  smsRoutes(app, rt);
  const params = new URLSearchParams({ From: CUSTOMER, Body: "Are you open Saturday?", MessageSid: "SM0001" });
  const sorted = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).reduce((t, [k, v]) => t + k + v, TWILIO.PUBLIC_URL + "/twilio/sms");
  const signature = createHmac("sha1", TWILIO.TWILIO_AUTH_TOKEN).update(sorted).digest("base64");
  const post = () => app.request("/twilio/sms", { method: "POST", headers: { "x-twilio-signature": signature, "content-type": "application/x-www-form-urlencoded" }, body: params.toString() });
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200, "the retry is answered too, so Twilio stops retrying");
  await rt.inbox.idle();
  assert.equal(inputs.length, 1, "the AI ran once");
  assert.equal(toCustomer().length, 1, "one reply");
  assert.deepEqual(await customerTexts(rt), ["Are you open Saturday?"]);
});

test("two quick texts get one AI turn and one reply", async () => {
  const { rt, inputs, toCustomer } = runtime({ batchMs: 40 });
  const a = handleText(rt, CUSTOMER, "Hi");
  const b = handleText(rt, CUSTOMER, "are you open Saturday?");
  await Promise.all([a, b]);
  assert.equal(inputs.length, 1);
  assert.match(inputs[0], /Hi[\s\S]*are you open Saturday\?/, "the AI saw both, in order");
  assert.equal(toCustomer().length, 1);
  assert.deepEqual(await customerTexts(rt), ["Hi", "are you open Saturday?"]);
});

test("a restart mid-turn: the text is answered once, and isn't added to the conversation twice", async () => {
  const db = join(mkdtempSync(join(tmpdir(), "openline-inbox-")), "t.db");
  const before = runtime({ db, hang: true });
  void handleText(before.rt, CUSTOMER, "Can I book an MOT?");
  await until(async () => before.inputs.length === 1); // the AI is thinking ... and the process dies here
  assert.equal(before.toCustomer().length, 0);

  const after = runtime({ db });
  assert.equal(after.rt.inbox.recover(), 1);
  await after.rt.inbox.idle();
  assert.equal(after.inputs.length, 1, "the AI ran again on what it hadn't answered");
  assert.equal(after.toCustomer().length, 1);
  assert.deepEqual(await customerTexts(after.rt), ["Can I book an MOT?"]);
});

test("a restart just after the reply went out: nothing is sent again", async () => {
  const db = join(mkdtempSync(join(tmpdir(), "openline-inbox-")), "t.db");
  const first = runtime({ db });
  await handleText(first.rt, CUSTOMER, "Can I book an MOT?");
  assert.equal(first.toCustomer().length, 1);
  // The reply was sent, but the process died before the inbox recorded the event as done.
  first.rt.store.rawRun("UPDATE inbound_events SET status = 'processing'");

  const after = runtime({ db });
  assert.equal(after.rt.inbox.recover(), 1);
  await after.rt.inbox.idle();
  assert.equal(after.inputs.length, 0, "the AI had already answered, so it isn't asked again");
  assert.equal(after.toCustomer().length, 0, "the outbox key stops a second send");
  assert.equal(after.rt.store.rawAll("SELECT status FROM inbound_events")[0].status, "done");
});
