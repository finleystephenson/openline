// Shared set-up for tests: a gate on an in-memory SQLite store, with fake transports that record what they were asked to send.

import { SqliteStore } from "./adapters/sqlite-store.ts";
import { defaultPolicy, SendGate, type GatePolicy, type Human, type OutboundRequest, type SendChannel, type TpsCheck } from "./core/gate.ts";
import type { Customer } from "./core/types.ts";

export const STAFF: Human = { kind: "staff", id: "staff:sam", name: "Sam" };

export type Sent = { channel: SendChannel; to: string; body: string; subject?: string };

export function setup(o: { policy?: Partial<GatePolicy>; tps?: TpsCheck; paused?: () => boolean; noTransport?: SendChannel[]; fail?: boolean; staffNumbers?: string[] } = {}) {
  let t = Date.parse("2026-11-26T10:00:00Z");
  const clock = () => new Date(t);
  const store = new SqliteStore(":memory:", clock);
  const sent: Sent[] = [];
  const transports: Partial<Record<SendChannel, (m: { to: string; body: string; subject?: string }) => Promise<{ ok: true } | { ok: false; error: string }>>> = {};
  for (const ch of ["email", "sms", "call", "whatsapp"] as const) {
    if (o.noTransport?.includes(ch)) continue;
    transports[ch] = async (m) => {
      sent.push({ channel: ch, ...m });
      return o.fail ? { ok: false, error: "provider said no" } : { ok: true };
    };
  }
  const policy = defaultPolicy({ sender: { name: "Garage Co", address: "1 High Street, Leeds" }, ...o.policy });
  const gate = new SendGate({ store, policy, transports, tps: o.tps, clock, paused: o.paused, staffNumbers: o.staffNumbers });
  return {
    store, gate, sent, policy,
    advanceDays: (d: number) => { t += d * 86_400_000; },
    contact: (c: Partial<Customer> = {}) => store.createCustomer({ phone: "+447700900001", email: "pat@example.test", recipientType: "individual", ...c }),
  };
}

export const msg = (contactId: string, over: Partial<OutboundRequest> = {}): OutboundRequest => ({
  channel: "sms", contactId, kind: "marketing", body: "Hi, quick question about your vans.", author: { kind: "ai" }, ...over,
});
