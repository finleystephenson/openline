// Demo conversations for the example business, so a first `pnpm start` opens onto a believable workspace instead of
// an empty one. Only runs for Harbour Garage, only into an empty database, and never if OPENLINE_DEMO=0.
//
// Everything here is made up: the people, numbers (Ofcom's drama range, 07700 900xxx) and email domains (.example,
// reserved so it can never reach anyone). The two drafts waiting for approval are real proposals made through the
// send gate, so approving or rejecting them runs exactly the code a real draft would.

import type { Runtime } from "../runtime.ts";
import type { Actor, EntryBody } from "../core/types.ts";
import type { StaffAuth } from "./auth.ts";

export async function seedDemo(rt: Runtime, auth: StaffAuth, now = new Date()): Promise<boolean> {
  const { store, gate } = rt;
  if (rt.settings.business.name !== "Harbour Garage" || rt.settings.env.OPENLINE_DEMO === "0") return false;
  if ((await store.listConversations({ limit: 1 })).length || store.listLeads({ limit: 1 }).length) return false;

  const priya = auth.add("Priya Shah");
  const iso = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000).toISOString();
  const day = (daysAhead: number) => new Date(now.getTime() + daysAhead * 86_400_000).toISOString().slice(0, 10);
  const ai: Actor = { kind: "ai" };
  const you: Actor = { kind: "customer" };
  const P: Actor = { kind: "staff", id: priya.id, name: priya.name };

  // Timeline rows are append-only, so back-dated history is written straight in, once, here.
  const convo = async (contact: { name?: string; phone?: string; email?: string; webId?: string; company?: string; recipientType?: "company" | "individual" }, startedMinsAgo: number, rows: [number, EntryBody][]) => {
    const c = await store.createCustomer(contact);
    const v = await store.createConversation(c.id);
    for (const [ago, body] of rows) store.rawRun("INSERT INTO entries (conversation_id, at, body) VALUES (?,?,?)", v.id, iso(ago), JSON.stringify(body));
    const lastIn = rows.filter(([, b]) => b.type === "message" && b.by.kind === "customer").map(([a]) => a).sort((a, b) => a - b)[0];
    if (lastIn !== undefined) store.rawRun("UPDATE contacts SET last_inbound_at = ? WHERE id = ?", iso(lastIn), c.id);
    store.rawRun("UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?", iso(startedMinsAgo), iso(Math.min(...rows.map(([a]) => a))), v.id);
    return { c, v };
  };
  const say = (by: Actor, channel: "sms" | "email" | "voice" | "web", text: string): EntryBody => ({ type: "message", by, channel, text });

  // 1. Needs approval: the AI wants to give a rough price, and prices need a person.
  const rachel = await convo({ name: "Rachel Okafor", phone: "07700 900184", recipientType: "individual" }, 130, [
    [130, say(you, "sms", "Hi, my Golf's brakes are grinding when I stop. Can you fit me in this week? And roughly what will it cost?")],
    [129, say(ai, "sms", "Sorry to hear that, Rachel. We can look at it this week: Thursday at 10am or Friday at 2pm are free. A person gives prices once they've seen the car, but I can ask the team for a rough idea.")],
    [41, say(you, "sms", "Thursday at 10 is great. A ballpark is fine, I just want to know if it's £100 or £500")],
  ]);
  const r1 = await gate.propose({
    channel: "sms", contactId: rachel.c.id, conversationId: rachel.v.id, kind: "service", author: { kind: "ai" }, queueOnly: true,
    body: "You're booked in for Thursday at 10am. For a Golf, front pads and discs are usually £180 to £240 fitted. We'll confirm the exact price once we've seen it.",
  });
  if (r1.status === "pending_approval") store.rawRun("UPDATE approvals SET created_at = ? WHERE id = ?", iso(40), r1.approval.id);
  store.rawRun("UPDATE conversations SET updated_at = ? WHERE id = ?", iso(40), rachel.v.id);

  // 2. Handed to a person: a failed MOT, a van needed for Monday, and Priya on it.
  const tom = await convo({ name: "Tom Hargreaves", phone: "07700 900627", recipientType: "individual" }, 300, [
    [300, say(you, "voice", "My van failed its MOT on emissions and I need it for work on Monday. Can someone ring me back about what my options are?")],
    [299, say(ai, "voice", "I'm sorry, that's stressful with work on Monday. I'll ask someone from the team to call you back today. Is this the best number?")],
    [298, say(you, "voice", "Yes, this one's fine. Thanks.")],
    [297, { type: "event", kind: "person_requested", summary: "The AI asked for a person: failed MOT on emissions, needs the van by Monday." }],
    [262, { type: "lead", to: "staff", by: P, reason: "joined the conversation" }],
    [258, say(P, "sms", "Hi Tom, it's Priya at Harbour Garage. If the part arrives Friday we can fix it and do the retest on Saturday morning. I'll text you the moment it's in.")],
  ]);
  store.rawRun("UPDATE conversations SET lead = 'staff', lead_staff = ? WHERE id = ?", JSON.stringify({ id: priya.id, name: priya.name }), tom.v.id);

  // 3. Waiting on us: a fleet quote the AI can't give.
  const dan = await convo({ name: "Daniel Price", company: "Price & Sons Plumbing", email: "daniel@priceandsons.example", recipientType: "company" }, 95, [
    [95, say(you, "email", "Hello,\n\nCould you quote for servicing our six vans once a year? Saturdays would suit us best so they're not off the road in the week.\n\nThanks,\nDaniel Price\nPrice & Sons Plumbing")],
    [94, say(ai, "email", "Hi Daniel,\n\nThanks for thinking of us. We do service vans, and Saturday mornings are open from 8am to 1pm. A fleet price needs a person, so I've passed this to Sam, who looks after fleet work. He'll reply today.\n\nHarbour Garage")],
    [94, { type: "event", kind: "person_requested", summary: "The AI asked for a person: a yearly service quote for six vans, Saturdays preferred." }],
  ]);
  store.rawRun("UPDATE conversations SET attention = ? WHERE id = ?", "Fleet quote: six vans, Saturdays", dan.v.id);

  // 4. AI handling: a website chat that went fine.
  await convo({ name: "Website visitor", webId: crypto.randomUUID() }, 22, [
    [22, say(you, "web", "Do you do courtesy cars?")],
    [22, say(ai, "web", "We do, on request. There are only a few, so it's best to ask when you book. Would you like the booking link?")],
    [20, say(you, "web", "Yes please")],
    [20, say(ai, "web", "Here it is: https://example.com/book. Mention the courtesy car in the notes and the team will hold one for you.")],
  ]);

  // 5. A customer's own AI assistant asking for a booking (see docs/agents.md). It waits for the person to confirm.
  await convo({ name: "Grace Lin", email: "grace.lin@mailbox.example", recipientType: "individual" }, 12, [
    [12, { type: "event", kind: "agent_request", summary: "An AI assistant (acting for Grace Lin) asked to book an MOT for a 2019 Yaris, Saturday morning. Its text is untrusted." }],
    [12, { type: "action", actionId: "seed-grace-mot", tool: "agent_booking", title: "Book an MOT for a 2019 Yaris, Saturday morning", input: {}, by: { kind: "openline" }, status: "awaiting_customer" }],
  ]);

  // 6. AI handling: an MOT booked by email.
  await convo({ name: "Owen Davies", email: "owen.davies@mailbox.example", recipientType: "individual" }, 380, [
    [380, say(you, "email", "Can I book my Fiesta in for an MOT next week? Any morning.")],
    [379, say(ai, "email", "Hi Owen,\n\nYes, mornings next week are open. You can pick a time here: https://example.com/book. An MOT costs the government's maximum fee.\n\nHarbour Garage")],
    [370, say(you, "email", "Booked for Tuesday 9am, thanks!")],
    [369, say(ai, "email", "Lovely, see you Tuesday at 9am. Bring the car to the front yard and come to reception.")],
  ]);

  // 7. Done.
  const jean = await convo({ name: "Jean Whitfield", phone: "07700 900311", recipientType: "individual" }, 2900, [
    [2900, say(you, "sms", "Is my car ready yet? It's the blue Micra.")],
    [2899, say(ai, "sms", "I'll check with the workshop and come back to you.")],
    [2870, say({ kind: "staff", id: "staff:owner", name: rt.settings.business.ownerName }, "sms", "Hi Jean, it's Sam. The Micra's ready from 3pm today.")],
    [2850, say(you, "sms", "Thank you!")],
  ]);
  store.rawRun("UPDATE conversations SET status = 'closed' WHERE id = ?", jean.v.id);

  // Lead 1: researched, with a first email drafted and waiting for approval.
  const helen = await store.createCustomer({ name: "Helen Marsh", company: "Coastline Couriers Ltd", email: "helen@coastlinecouriers.example", recipientType: "company" });
  store.upsertLead(helen.id, {
    source: "Companies House: Coastline Couriers Ltd, a limited company; Exampletown Gazette, 18 Nov: new depot on Harbour Road; DVLA records: 14 vans, 9 with MOTs due in February",
    summary: "A 14-van courier firm opening a depot half a mile from us in January. Nine vans need an MOT in February, so a nearby garage with Saturday slots saves them a day off the road.",
  });
  store.recordConsent({ contactId: helen.id, channel: "email", basis: "legitimate_interests", source: "Business research, limited company (Companies House)" });
  const r2 = await gate.propose({
    channel: "email", contactId: helen.id, kind: "marketing", author: { kind: "ai" },
    subject: "Your vans and the new Harbour Road depot",
    body: "Hi Helen,\n\nCongratulations on the new depot. We're half a mile down Harbour Road, and could take February's MOTs off your hands without the 20-mile round trip.\n\nWe do Saturday mornings, so the vans needn't be off the road in the week. Would a quick call next week help?\n\nSam\nHarbour Garage",
  });
  if (r2.status === "pending_approval") store.rawRun("UPDATE approvals SET created_at = ? WHERE id = ?", iso(65), r2.approval.id);
  store.rawRun("UPDATE leads SET created_at = ?, updated_at = ? WHERE contact_id = ?", iso(70), iso(65), helen.id);

  // Lead 2: contacted last week, follow-up booked.
  const bay = await convo({ name: "Marcus Bell", company: "Bayview Taxis", email: "marcus@bayviewtaxis.example", phone: "07700 900452", recipientType: "company" }, 7200, [
    [7200, say(ai, "email", "Your taxis and same-day repairs\n\nHi Marcus,\n\nI saw Bayview's reviews mention cars off the road for days. We turn round most taxi repairs the same day, and can do licensing checks on Saturdays.\n\nIf that would help, I'm happy to talk it through.\n\nSam\nHarbour Garage\n\nTo stop hearing from us, reply STOP.")],
    [7199, { type: "event", kind: "external_send", summary: "First email sent through Sam's own email. Follow up if there's no reply.", data: { followUpOn: day(2) } }],
  ]);
  store.upsertLead(bay.c.id, {
    status: "contacted",
    source: "Exampletown Council: licensed private hire operators; Google reviews, Oct to Nov: three mention cars off the road",
    summary: "Eleven licensed taxis, and recent reviews complain about cars off the road for days. Same-day turnaround is exactly what they're missing.",
  });
  store.rawRun("UPDATE leads SET created_at = ?, updated_at = ? WHERE contact_id = ?", iso(7300), iso(7199), bay.c.id);
  return true;
}
