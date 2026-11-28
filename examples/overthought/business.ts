// Overthought & Co.'s OpenLine profile: what the AI knows and, above all, who may do what.
//
// The policy is the interesting part. Looking things up is the AI's job. Anything that spends the customer's money
// or changes their order happens only once they tap Confirm. Money going back the other way (refunds, credit)
// needs a colleague. Everything else in Overthought's systems (email, social, the books) isn't offered at all.

import { defineBusiness } from "../../src/core/business.ts";
import type { OverthoughtWorld } from "./connector.ts";

export function overthoughtBusiness(world: OverthoughtWorld) {
  const skuName = new Map(world.products.flatMap((p) => (p.variants ?? []).map((v) => [v.sku, v.name === p.name ? p.name : `${p.name} (${v.name})`] as const)));
  const items = (i: { items?: { sku: string; qty: number }[] }) =>
    (i.items ?? []).map((x) => `${x.qty} × ${skuName.get(x.sku) ?? x.sku}`).join(", ");
  // Customers and staff see "order 10695", never the system's "ORD-10695".
  const plain = (n?: string) => String(n ?? "").replace(/^[A-Z]+-/, "");

  return defineBusiness({
    name: "Overthought & Co.",
    knowledge: `Overthought & Co. sells ordinary things, properly thought through: carefully designed objects and a few unusual experiences. It's a fictional business with a straight face and a good sense of humour; play it straight, warmly, and never wink at the customer.
Everything you say about products, prices, stock, delivery, policies and orders comes from the tools. Search before you answer; check stock and delivery before you promise anything.
To look up someone's orders or bookings, verify them first (verify_customer) unless they're already signed in.
Payment is by card, and the customer's card is already saved on their account: it's the shop's test card 4242 4242 4242 4242, so call it "your card ending 4242" and use that number when placing the order. Don't list payment methods, never mention test cards, and never ask for card details.
Reference numbers: the systems write them with a prefix (ORD-10695, RET-204). Never say the prefix to a customer: say "order 10695", "return 204". When a customer gives a bare number, add the prefix yourself before looking it up.`,
    policy: {
      // Looking things up and helping: the AI does these itself.
      "search_*": "auto", "get_*": "auto", "list_orders": "auto", "list_bookings": "auto", "list_repairs": "auto", "list_cases": "auto",
      "list_policies": "auto", "compare_products": "auto", "check_*": "auto", "delivery_options": "auto", "payment_methods": "auto",
      "verify_customer": "auto", "open_case": "auto", "add_case_note": "auto", "report_problem": "auto", "register_product": "auto",
      // Done in the customer's name: they confirm first.
      "create_customer": "customer", "place_order": "customer", "update_order": "customer", "cancel_order": "customer",
      "create_booking": "customer", "reschedule_booking": "customer", "cancel_booking": "customer",
      "create_return": "customer", "create_repair": "customer", "approve_repair_quote": "customer",
      // Money back to the customer: a colleague approves.
      "issue_refund": "staff", "add_goodwill_credit": "staff",
    },
    titles: {
      place_order: (i) => `Place order: ${items(i)}`,
      update_order: (i) => `Change order ${plain(i.order_number)}${i.delivery_method ? `: ${i.delivery_method} delivery` : i.address ? ": new address" : ""}`,
      cancel_order: (i) => `Cancel order ${plain(i.order_number)}`,
      create_booking: (i) => `Book ${i.service_id ?? "a session"}${i.date ? ` on ${i.date}` : ""}`,
      create_return: (i) => `Return from order ${plain(i.order_number)}`,
      issue_refund: (i) => `Refund${i.amount ? ` £${i.amount}` : ""}${i.order_number ? ` on order ${plain(i.order_number)}` : ""}`,
      add_goodwill_credit: (i) => `Goodwill credit${i.amount ? ` of £${i.amount}` : ""}`,
    },
    limits: { dailySpendUsd: 6, messagesPerConversation: 40 },
  });
}
