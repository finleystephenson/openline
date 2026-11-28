// A Store that keeps everything in memory. For tests, and for the showcase page, where each visitor's conversation
// lives only as long as their browser tab. Same behaviour as the SQLite store; the shared tests check both.

import type { Store } from "../core/ports.ts";
import type { Conversation, Customer, Entry, EntryBody } from "../core/types.ts";

export function memoryStore(now: () => Date = () => new Date()): Store {
  const customers = new Map<string, Customer>();
  const conversations = new Map<string, Conversation>();
  const timelines = new Map<string, Entry[]>();
  const transcripts = new Map<string, unknown[]>();
  const spend = new Map<string, number>();
  let nextEntry = 1;
  let nextId = 1;
  const iso = () => now().toISOString();
  const day = () => iso().slice(0, 10);
  const copy = <T>(x: T): T => structuredClone(x);
  const must = <T>(x: T | undefined, what: string): T => {
    if (x === undefined) throw new Error(`No such ${what}`);
    return x;
  };

  return {
    async customer(key) {
      for (const c of customers.values()) {
        if ((key.webId && c.webId === key.webId) || (key.phone && c.phone === key.phone) || (key.email && c.email === key.email) || (key.ref && c.ref === key.ref)) return copy(c);
      }
      return null;
    },
    async createCustomer(c) {
      const made = { id: `C${nextId++}`, ...c };
      customers.set(made.id, made);
      return copy(made);
    },
    async updateCustomer(id, patch) {
      const c = { ...must(customers.get(id), "customer"), ...patch };
      customers.set(id, c);
      return copy(c);
    },
    async getCustomer(id) {
      return copy(must(customers.get(id), "customer"));
    },

    async openConversation(customerId) {
      const open = [...conversations.values()].filter((c) => c.customerId === customerId && c.status === "open");
      return open.length ? copy(open.at(-1)!) : null;
    },
    async createConversation(customerId) {
      const t = iso();
      const c: Conversation = { id: `V${nextId++}`, customerId, lead: "ai", status: "open", aiSeen: 0, createdAt: t, updatedAt: t };
      conversations.set(c.id, c);
      timelines.set(c.id, []);
      return copy(c);
    },
    async getConversation(id) {
      return copy(must(conversations.get(id), "conversation"));
    },
    async updateConversation(id, patch) {
      const c = { ...must(conversations.get(id), "conversation"), ...patch, updatedAt: iso() };
      for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined) delete c[k];
      conversations.set(id, c);
      return copy(c);
    },
    async listConversations(opts = {}) {
      return [...conversations.values()]
        .filter((c) => !opts.status || c.status === opts.status)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, opts.limit ?? 100)
        .map(copy);
    },

    async append(conversationId, body: EntryBody) {
      const list = must(timelines.get(conversationId), "conversation");
      const e = { ...copy(body), id: nextEntry++, conversationId, at: iso() } as Entry;
      list.push(e);
      const c = conversations.get(conversationId)!;
      c.updatedAt = e.at;
      return copy(e);
    },
    async entries(conversationId, afterId = 0) {
      return must(timelines.get(conversationId), "conversation").filter((e) => e.id > afterId).map(copy);
    },

    async transcript(conversationId) {
      return copy(transcripts.get(conversationId) ?? []);
    },
    async saveTranscript(conversationId, t) {
      transcripts.set(conversationId, copy(t));
    },

    async addSpend(usd) {
      spend.set(day(), (spend.get(day()) ?? 0) + usd);
    },
    async spendToday() {
      return spend.get(day()) ?? 0;
    },
  };
}
