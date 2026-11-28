// The front desk's own tools: what a small business's assistant can do beyond talking. Two, on purpose.
// Everything it saves is data about a stranger, so it is stored as data (a lead's summary), never as instructions.

import { z } from "zod";
import type { SqliteStore } from "../adapters/sqlite-store.ts";
import type { Connector } from "../core/ports.ts";
import type { ToolSpec } from "../core/types.ts";

const Enquiry = z.object({ about: z.string().max(1000), name: z.string().max(200), business: z.string().max(200), contact: z.string().max(200) });

export function frontDeskConnector(o: { store: SqliteStore; bookingUrl?: string }): Connector {
  const tools: ToolSpec[] = [
    {
      name: "save_enquiry",
      description: "Record a real enquiry: someone with a need, a problem or a goal. Call it once you know what they're after, even if they don't book. Write 'unknown' for anything not given.",
      inputSchema: {
        type: "object",
        properties: {
          about: { type: "string", description: "What they want, in their terms." },
          name: { type: "string", description: "Their name, or 'unknown'." },
          business: { type: "string", description: "Their business, or 'unknown'." },
          contact: { type: "string", description: "How to reach them (phone or email), or 'unknown'." },
        },
        required: ["about", "name", "business", "contact"],
        additionalProperties: false,
      },
    },
  ];
  if (o.bookingUrl) {
    tools.push({ name: "share_booking_link", description: "Get the link for booking a call or visit. Include it in your reply.", inputSchema: { type: "object", properties: {}, additionalProperties: false } });
  }
  return {
    name: "front desk",
    async tools() {
      return tools;
    },
    async call(tool, input, ctx) {
      if (tool === "share_booking_link" && o.bookingUrl) return { ok: true, data: { url: o.bookingUrl } };
      if (tool === "save_enquiry") {
        const a = Enquiry.safeParse(input);
        if (!a.success) return { ok: false, error: { code: "invalid_input", message: a.error.message } };
        const conv = await o.store.getConversation(ctx.conversationId);
        const known = (v: string) => (v.trim() && v.trim().toLowerCase() !== "unknown" ? v.trim() : undefined);
        // Name and company are stored as claims by the customer. recipientType is NOT set from here: only a person does that.
        await o.store.updateCustomer(conv.customerId, { name: known(a.data.name), company: known(a.data.business) });
        o.store.upsertLead(conv.customerId, { source: "front desk", summary: `${a.data.about} (contact given: ${a.data.contact})` });
        return { ok: true, data: { saved: true } };
      }
      return { ok: false, error: { code: "unknown_tool", message: `There's no tool called ${tool}.` } };
    },
  };
}
