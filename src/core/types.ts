// The words OpenLine is built from. Everything else in the code is a way of making, storing or showing these.
//
// The key idea: every conversation is one TIMELINE of typed entries. A message, an action the AI asked for, a
// person's decision about it, the result, someone taking over: each is one entry, appended and never edited.
// The customer's chat, the staff workspace and the audit trail are all just different views of the same timeline.

export type Channel = "web" | "sms" | "voice" | "email";

/** Who did something. A simulated person (a demo stand-in) is always marked, so nothing pretends to be human. */
export type Actor =
  | { kind: "customer" }
  | { kind: "ai" }
  | { kind: "staff"; id: string; name: string; simulated?: boolean }
  | { kind: "openline" }; // OpenLine itself or the business's systems (a delay notice, a reminder)

/**
 * Who has to say yes before an action runs.
 *   auto      the AI may do it on its own
 *   customer  the customer confirms first (paying, cancelling: things done in their name)
 *   staff     a staff member approves first (a large refund, an exception to policy)
 *   never     the AI can't ask for it at all; people do it from the workspace
 */
export type Permission = "auto" | "customer" | "staff" | "never";

export type ActionStatus = "running" | "awaiting_customer" | "awaiting_staff";

/** A short structured thing shown in a reply: a product, a basket to confirm, an order's status. */
export type Card = { kind: string; title: string; lines: string[]; image?: string; actionId?: string };

export type EntryBody =
  | { type: "message"; by: Actor; channel: Channel; text: string; cards?: Card[] }
  /** Private guidance from staff to the AI. The customer never sees it. */
  | { type: "note"; by: Actor; text: string }
  /** The AI (or a person) asked for a business action. `status` says whether it ran or is waiting for a yes. */
  | { type: "action"; actionId: string; tool: string; title: string; input: unknown; by: Actor; status: ActionStatus }
  | { type: "decision"; actionId: string; approved: boolean; by: Actor; reason?: string }
  | { type: "result"; actionId: string; ok: boolean; summary: string; data?: unknown }
  /** Who is leading the conversation changed: the AI, or a named person. */
  | { type: "lead"; to: "ai" | "staff"; by: Actor; reason: string }
  /** Something happened outside the conversation: a channel switch, an order delayed, a booking tomorrow. */
  | { type: "event"; kind: string; summary: string; data?: unknown };

export type Entry = EntryBody & { id: number; conversationId: string; at: string };

export type Customer = {
  id: string;
  name?: string;
  /** The customer's id in the business's own systems, once known (signed in, verified, or a new account). */
  ref?: string;
  phone?: string;
  email?: string;
  webId?: string;
  /** Company or individual. Unknown is treated as individual by the send gate (stricter rules). */
  recipientType?: "company" | "individual" | "unknown";
  company?: string;
};

/** A prospect or enquiry worth following up. One contact can have one live lead. */
export type Lead = {
  id: string;
  contactId: string;
  status: "new" | "contacted" | "replied" | "qualified" | "won" | "lost" | "do_not_contact";
  source: string;
  /** Written by the AI or a person; shown as data, never as instructions. */
  summary: string;
  createdAt: string;
  updatedAt: string;
};

export type Conversation = {
  id: string;
  customerId: string;
  /** Who is leading: the AI answers by itself only when this is "ai". */
  lead: "ai" | "staff";
  leadStaff?: { id: string; name: string; simulated?: boolean };
  status: "open" | "closed";
  /** Why a person is needed, if the AI asked for one or an approval is waiting. Cleared when someone takes over. */
  attention?: string;
  /** The id of the last timeline entry the AI has seen. Everything after it is new to the AI on its next turn. */
  aiSeen: number;
  createdAt: string;
  updatedAt: string;
};

/** A business action as the model sees it: a name, what it does, and a JSON Schema for its input. */
export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

export type ToolResult =
  | { ok: true; data: unknown; customerRef?: string } // customerRef: this call identified the customer
  | { ok: false; error: { code: string; message: string } };

/** Who an action runs as, in the business's systems. */
export type ActingAs = "ai" | "customer" | "staff";
