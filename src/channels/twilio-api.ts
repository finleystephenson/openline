// Twilio, and nothing else: signature checking and the two things OpenLine sends (a text, a call). Plain HTTPS calls
// beat a large SDK for two endpoints. Only runtime.ts hands these to the send gate; a test checks nothing else imports them.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Transport } from "../core/gate.ts";

export type TwilioSettings = { sid: string; token: string; number: string; publicUrl: string };

const auth = (t: TwilioSettings) => "Basic " + Buffer.from(`${t.sid}:${t.token}`).toString("base64");

/** Sends a text from OpenLine's number. */
export function smsTransport(t: TwilioSettings): Transport {
  return async ({ to, body }) => {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: auth(t) },
      body: new URLSearchParams({ To: to, From: t.number, Body: body }),
    });
    if (!res.ok) return { ok: false, error: `Twilio refused the text (${res.status})` };
    const j = (await res.json().catch(() => ({}))) as { sid?: string };
    return { ok: true, id: j.sid };
  };
}

/** Rings someone and connects them to the live-call relay. `twiml` says what happens when they pick up. */
export function callTransport(t: TwilioSettings, twiml: string, timeLimitSeconds: number): Transport {
  return async ({ to }) => {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json`, {
      method: "POST",
      headers: { Authorization: auth(t) },
      // TimeLimit is Twilio's own hard stop, as a backstop to the server's call timer.
      body: new URLSearchParams({ To: to, From: t.number, Twiml: twiml, TimeLimit: String(timeLimitSeconds) }),
    });
    if (!res.ok) return { ok: false, error: `Twilio refused the call (${res.status})` };
    const j = (await res.json().catch(() => ({}))) as { sid?: string };
    return { ok: true, id: j.sid };
  };
}

/**
 * Checks X-Twilio-Signature: a base64 HMAC-SHA1, keyed with the auth token, of the full public URL followed by
 * every form field's name and value in sorted order. Compared in constant time so the check leaks nothing.
 */
export function validTwilioSignature(authToken: string, url: string, params: URLSearchParams, signature: string | null): boolean {
  if (!signature) return false;
  const sorted = [...params.entries()].sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1));
  const signed = sorted.reduce((text, [k, v]) => text + k + v, url);
  const expected = Buffer.from(createHmac("sha1", authToken).update(signed, "utf8").digest("base64"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Phone numbers in logs are masked: logs get copied around, and a number is personal data. */
export function mask(phone: string): string {
  return phone.length > 4 ? "…" + phone.slice(-4) : "…";
}
