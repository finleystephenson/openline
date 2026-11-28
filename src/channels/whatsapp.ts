// WhatsApp Business Platform (Cloud API) sending, as a transport for the send gate. OFF by default: it is only built
// when WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN are set AND the business turns the whatsapp channel on.
// Sending only: there is no inbound webhook yet. Read docs/whatsapp.md before switching it on.
// Only runtime.ts hands this to the gate; a test checks nothing else imports it.
//
// Free-form text is only accepted by WhatsApp inside 24 hours of the customer's last message. Outside that, WhatsApp
// refuses it (we return its error) and an approved template would be needed, which this stub does not send.

import type { Transport } from "../core/gate.ts";

export type WhatsAppSettings = { phoneNumberId: string; accessToken: string; apiVersion?: string };

export function whatsappTransport(s: WhatsAppSettings, fetchImpl: typeof fetch = fetch): Transport {
  return async ({ to, body }) => {
    const res = await fetchImpl(`https://graph.facebook.com/${s.apiVersion ?? "v21.0"}/${s.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s.accessToken}`, "Content-Type": "application/json" },
      // WhatsApp wants the number in international form without the leading "+".
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), type: "text", text: { body } }),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, error: `WhatsApp refused the message (${res.status}${j.error?.message ? ": " + j.error.message.slice(0, 120) : ""})` };
    }
    const j = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[] };
    return { ok: true, id: j.messages?.[0]?.id };
  };
}
