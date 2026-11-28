import assert from "node:assert/strict";
import { test } from "node:test";
import { setup, msg } from "../testing.ts";
import { whatsappTransport } from "./whatsapp.ts";

test("the transport posts the Cloud API shape and reports WhatsApp's refusals", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return calls.length === 1 ? new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 }) : new Response(JSON.stringify({ error: { message: "outside 24h window" } }), { status: 400 });
  }) as unknown as typeof fetch;
  const send = whatsappTransport({ phoneNumberId: "123", accessToken: "tok" }, fake);
  assert.deepEqual(await send({ to: "+447700900001", body: "Hi" }), { ok: true, id: "wamid.1" });
  assert.match(calls[0].url, /graph\.facebook\.com\/v[\d.]+\/123\/messages$/);
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { messaging_product: "whatsapp", recipient_type: "individual", to: "447700900001", type: "text", text: { body: "Hi" } });
  const bad = await send({ to: "+447700900001", body: "Hi" });
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /outside 24h window/);
});

test("WhatsApp goes through the gate: off by default, blocked for opted-out contacts, and only sent when allowed", async () => {
  const off = setup({ policy: { channels: { whatsapp: { enabled: false } } as never } });
  const c1 = await off.contact();
  assert.equal((await off.gate.propose(msg(c1.id, { channel: "whatsapp", kind: "service" }))).status, "blocked");
  assert.equal(off.sent.length, 0);

  const on = setup({ policy: { approval: { reply: "off", outreach: "required", call: "off" } as never, channels: { whatsapp: { enabled: true } } as never } });
  const c = await on.contact();
  on.store.recordInbound(c.id, "sms"); // they wrote to us, so a reply is service
  on.gate.optOut({ contactId: c.id, reason: "said stop", source: "test" });
  assert.equal((await on.gate.propose(msg(c.id, { channel: "whatsapp", kind: "service" }))).status, "blocked");
  assert.equal(on.sent.length, 0, "a suppressed contact never reaches the transport");

  const ok = await on.contact({ phone: "+447700900002", email: "lee@example.test" });
  on.store.recordInbound(ok.id, "sms");
  const r = await on.gate.propose(msg(ok.id, { channel: "whatsapp", kind: "service", body: "Your van is ready." }));
  assert.equal(r.status, "sent");
  assert.deepEqual(on.sent.map((m) => [m.channel, m.to]), [["whatsapp", "+447700900002"]]);
});
