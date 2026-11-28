// The four things OpenLine plugs into. The core only ever talks to these interfaces, never to a database, a model
// vendor or a particular business directly, which is why the same core runs on a server, in tests and in a web page.
//
//   Store          where conversations and their timelines are kept (SQLite on a server, memory in tests)
//   ModelProvider  the AI model (Anthropic first; any provider that can call tools fits)
//   Connector      the business's own systems: orders, bookings, customers, policies
//   (channels)     web chat, text and phone sit outside the core and call OpenLine's methods; see src/channels

import type { ActingAs, Channel, Conversation, Customer, Entry, EntryBody, ToolResult, ToolSpec } from "./types.ts";

export interface Store {
  customer(key: { phone?: string; email?: string; webId?: string; ref?: string }): Promise<Customer | null>;
  createCustomer(c: Omit<Customer, "id">): Promise<Customer>;
  updateCustomer(id: string, patch: Partial<Omit<Customer, "id">>): Promise<Customer>;
  getCustomer(id: string): Promise<Customer>;

  /** The customer's open conversation, if any. One customer has one ongoing conversation across every channel. */
  openConversation(customerId: string): Promise<Conversation | null>;
  createConversation(customerId: string): Promise<Conversation>;
  getConversation(id: string): Promise<Conversation>;
  updateConversation(id: string, patch: Partial<Pick<Conversation, "lead" | "leadStaff" | "status" | "attention" | "aiSeen">>): Promise<Conversation>;
  listConversations(opts?: { status?: "open" | "closed"; limit?: number }): Promise<Conversation[]>;

  /** Timelines only grow: entries are appended, never edited, so the record of what happened can be trusted. */
  append(conversationId: string, body: EntryBody): Promise<Entry>;
  entries(conversationId: string, afterId?: number): Promise<Entry[]>;

  /** The model provider's own transcript for a conversation, kept exactly as the provider wrote it (see ModelProvider). */
  transcript(conversationId: string): Promise<unknown[]>;
  saveTranscript(conversationId: string, transcript: unknown[]): Promise<void>;

  addSpend(usd: number): Promise<void>;
  spendToday(): Promise<number>;
}

export type ModelInput =
  | { kind: "text"; text: string }
  | { kind: "tool_results"; results: { callId: string; content: string; isError?: boolean }[] };

export type ToolCall = { callId: string; name: string; input: unknown };

export type ModelStep = {
  /** The provider's transcript after this step. Opaque to the core; the provider only ever appends to it. */
  transcript: unknown[];
  text: string;
  calls: ToolCall[];
  stop: "done" | "tools" | "refused" | "limit";
  costUsd: number;
};

/**
 * The AI model. A provider owns its transcript format, because vendors need their own blocks replayed exactly
 * (Anthropic's thinking blocks are only valid if the history before them is unchanged). The core hands it new input
 * and gets back text and tool calls, so it never has to know any vendor's message format.
 */
export interface ModelProvider {
  readonly name: string;
  step(req: {
    transcript: unknown[];
    input: ModelInput[];
    system: string;
    tools: ToolSpec[];
    channel: Channel;
    onText?: (delta: string) => void;
  }): Promise<ModelStep>;
}

/**
 * A business's systems. `tools()` lists what can be done; `call()` does it as the AI, the customer or a staff member.
 * The business system enforces its own rules (stock, return windows, refund limits); OpenLine decides who may ask.
 */
export interface Connector {
  readonly name: string;
  tools(): Promise<ToolSpec[]>;
  call(tool: string, input: unknown, ctx: { as: ActingAs; conversationId: string; customerRef?: string; staffId?: string }): Promise<ToolResult>;
}
