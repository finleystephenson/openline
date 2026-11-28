// What the staff workspace shows, built from the store. Read-only: nothing here changes anything.
//
// Every conversation sits in exactly one view, checked in this order:
//   done       closed
//   approval   a message (or an action) is waiting for a person to say yes
//   person     a member of staff has taken it over
//   waiting    the AI asked for a person, or the customer has the last word
//   ai         the AI is looking after it
// Leads are their own list. A draft for a contact with no conversation yet shows up as a lead row.
//
// Only what the page needs is sent: no tool inputs, no raw event data, no addresses inside audit rows. Text from
// customers and leads is sent as plain strings; the page always renders it with textContent (see public/staff.js).

import type { SqliteStore } from "../adapters/sqlite-store.ts";
import { normaliseEmail, normalisePhone, type Approval, type GatePolicy, type SendChannel } from "../core/gate.ts";
import type { Channel, Conversation, Customer, Entry, Lead } from "../core/types.ts";

export type View = "approval" | "waiting" | "person" | "ai" | "done" | "leads";
export const VIEWS: View[] = ["approval", "waiting", "person", "ai", "done", "leads"];
/** The icon a row gets. "agent" is a customer's own AI assistant. */
export type RowChannel = "email" | "sms" | "call" | "whatsapp" | "chat" | "agent";
type Handler = { kind: "ai" } | { kind: "staff"; name: string };

export type Row = {
  kind: "conversation" | "lead";
  id: string; // conversation id, or contact id for a lead row
  name: string;
  company?: string;
  channel: RowChannel;
  last: string;
  lastBy: "customer" | "ai" | "staff" | "system";
  draft?: string;
  at: string;
  handler: Handler;
  view: View;
  leadStatus?: Lead["status"];
};

export type Check = { ok: boolean; label: string };
export type DraftView = {
  id: string; status: Approval["status"]; channel: SendChannel; to: string; subject?: string; body: string; hash: string;
  kind: Approval["kind"]; author: "ai" | "assistant" | "system" | "staff"; createdAt: string; decidedBy?: string; decidedAt?: string; reason?: string;
  checks?: Check[];
};
export type Item =
  | { type: "message"; id: string; at: string; by: "customer" | "ai" | "staff" | "system"; name?: string; channel: RowChannel; text: string }
  | { type: "note"; id: string; at: string; name: string; text: string }
  | { type: "event"; id: string; at: string; text: string; tone: "plain" | "person" | "lead" }
  | { type: "action"; id: string; at: string; actionId: string; title: string; waiting: boolean; outcome?: string }
  | { type: "draft"; id: string; at: string; draft: DraftView };

export const channelOf = (c: Channel | SendChannel): RowChannel =>
  c === "web" ? "chat" : c === "voice" ? "call" : c;

const oneLine = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

export function displayName(c: Customer): string {
  if (c.name) return c.name;
  if (c.company) return c.company;
  if (c.email) return c.email;
  if (c.phone) return c.phone;
  return "Website visitor";
}

type Names = (staffId: string) => string;

export class Workspace {
  readonly #store: SqliteStore;
  readonly #policy: () => GatePolicy;
  readonly #names: Names;
  readonly #paused: () => boolean;
  readonly #now: () => Date;

  constructor(o: { store: SqliteStore; policy: () => GatePolicy; names: Names; paused: () => boolean; now?: () => Date }) {
    this.#store = o.store;
    this.#policy = o.policy;
    this.#names = o.names;
    this.#paused = o.paused;
    this.#now = o.now ?? (() => new Date());
  }

  /**
   * Approvals grouped by the conversation they belong to (or, failing that, the contact's latest one): the pending
   * ones, and the AI's approved ones, which count as the business's latest word even though they aren't timeline messages.
   */
  async #pendingByConversation(convs: Conversation[]) {
    const latest = new Map<string, string>();
    for (const c of convs) if (!latest.has(c.customerId)) latest.set(c.customerId, c.id); // convs come newest first
    const byConv = new Map<string, Approval[]>();
    const outByConv = new Map<string, Approval>();
    const orphans: Approval[] = [];
    for (const a of this.#store.listApprovals({ limit: 500 })) {
      const id = a.conversationId ?? latest.get(a.contactId);
      if (a.status === "pending") {
        if (!id) orphans.push(a);
        else byConv.set(id, [...(byConv.get(id) ?? []), a]);
      } else if (id && a.author.kind !== "staff" && ["sent", "approved_manual", "sending"].includes(a.status)) {
        const prev = outByConv.get(id);
        if (!prev || (a.decidedAt ?? a.createdAt) > (prev.decidedAt ?? prev.createdAt)) outByConv.set(id, a);
      }
    }
    return { byConv, orphans, outByConv };
  }

  async inbox(view: View): Promise<{ counts: Record<View, number>; rows: Row[] }> {
    const convs = await this.#store.listConversations({ limit: 300 });
    const { byConv, orphans, outByConv } = await this.#pendingByConversation(convs);
    const rows: Row[] = [];
    for (const conv of convs) rows.push(await this.#row(conv, byConv.get(conv.id) ?? [], outByConv.get(conv.id)));

    const leads = this.#store.listLeads({ limit: 300 });
    const leadRows = leads.map((l) => this.#leadRow(l, orphans.filter((a) => a.contactId === l.contactId)));
    // A draft for someone with no conversation and no lead still needs a person: show it under its contact.
    for (const a of orphans) {
      if (leads.some((l) => l.contactId === a.contactId)) continue;
      const c = this.#store.contact(a.contactId);
      if (c) rows.push({ kind: "lead", id: c.id, name: displayName(c), company: c.company, channel: channelOf(a.channel), last: oneLine(a.body), lastBy: "ai", draft: oneLine(a.body), at: a.createdAt, handler: { kind: "ai" }, view: "approval" });
    }
    const approvalLeads = leadRows.filter((r) => r.draft).map((r) => ({ ...r, view: "approval" as View }));

    const counts = Object.fromEntries(VIEWS.map((v) => [v, 0])) as Record<View, number>;
    for (const r of [...rows, ...approvalLeads]) counts[r.view]++;
    counts.leads = leads.filter((l) => !["won", "lost", "do_not_contact"].includes(l.status)).length;

    const list = view === "leads" ? leadRows : [...rows, ...approvalLeads].filter((r) => r.view === view);
    list.sort((a, b) => b.at.localeCompare(a.at));
    return { counts, rows: list };
  }

  async #row(conv: Conversation, pending: Approval[], out?: Approval): Promise<Row> {
    const c = await this.#store.getCustomer(conv.customerId);
    const es = await this.#store.entries(conv.id);
    const decided = new Set(es.flatMap((e) => (e.type === "decision" ? [e.actionId] : [])));
    const awaitingStaff = es.some((e) => e.type === "action" && e.status === "awaiting_staff" && !decided.has(e.actionId));
    const msgs = es.filter((e): e is Extract<Entry, { type: "message" }> => e.type === "message");
    const last = msgs.at(-1);
    const lastCustomer = msgs.filter((m) => m.by.kind === "customer").at(-1);
    const agentAt = es.filter((e) => e.type === "event" && e.kind === "agent_request").at(-1)?.at;
    const channel: RowChannel = agentAt && (!lastCustomer || agentAt >= lastCustomer.at) ? "agent" : lastCustomer ? channelOf(lastCustomer.channel) : last ? channelOf(last.channel) : pending[0] ? channelOf(pending[0].channel) : "chat";
    const lastEvent = es.filter((e) => e.type === "event" && e.kind !== "approval_sent").at(-1);
    // An approved draft newer than the last message is the latest word, from the AI.
    const outAt = out ? (out.decidedAt ?? out.createdAt) : "";
    const outLatest = !!out && (!last || outAt > last.at);
    const lastText = outLatest ? out!.body : last ? last.text : lastEvent && lastEvent.type === "event" ? lastEvent.summary : "";
    const view: View =
      conv.status === "closed" ? "done"
      : pending.length || awaitingStaff ? "approval"
      : conv.lead === "staff" ? "person"
      : conv.attention || (last?.by.kind === "customer" && !outLatest) ? "waiting"
      : "ai";
    return {
      kind: "conversation", id: conv.id, name: displayName(c), company: c.company, channel,
      last: oneLine(lastText), lastBy: outLatest ? "ai" : last ? byKind(last.by.kind) : "system",
      draft: pending[0] ? oneLine(pending[0].body) : undefined,
      at: [conv.updatedAt, outAt, ...pending.map((p) => p.createdAt)].sort().at(-1)!,
      handler: conv.lead === "staff" && conv.leadStaff ? { kind: "staff", name: conv.leadStaff.name } : { kind: "ai" },
      view,
    };
  }

  #leadRow(l: Lead & { contact: Customer }, drafts: Approval[]): Row {
    return {
      kind: "lead", id: l.contactId, name: displayName(l.contact), company: l.contact.company,
      channel: drafts[0] ? channelOf(drafts[0].channel) : l.source.startsWith("agent:") ? "agent" : l.contact.email ? "email" : "sms",
      last: oneLine(l.summary), lastBy: "ai", draft: drafts[0] ? oneLine(drafts[0].body) : undefined,
      at: [l.updatedAt, ...drafts.map((d) => d.createdAt)].sort().at(-1)!, handler: { kind: "ai" }, view: "leads", leadStatus: l.status,
    };
  }

  // ------------------------------------------------------------------ one conversation

  async conversation(id: string) {
    const conv = await this.#store.getConversation(id);
    const contact = await this.#store.getCustomer(conv.customerId);
    const convs = await this.#store.listConversations({ limit: 300 });
    const { byConv, outByConv } = await this.#pendingByConversation(convs);
    const row = await this.#row(conv, byConv.get(conv.id) ?? [], outByConv.get(conv.id));
    const es = await this.#store.entries(conv.id);
    const decisions = new Map(es.flatMap((e) => (e.type === "decision" ? [[e.actionId, e] as const] : [])));
    const results = new Map(es.flatMap((e) => (e.type === "result" ? [[e.actionId, e] as const] : [])));

    const items: Item[] = [];
    for (const e of es) {
      const id = `e${e.id}`;
      if (e.type === "message") items.push({ type: "message", id, at: e.at, by: byKind(e.by.kind), name: e.by.kind === "staff" ? e.by.name : undefined, channel: channelOf(e.channel), text: e.text });
      else if (e.type === "note") items.push({ type: "note", id, at: e.at, name: e.by.kind === "staff" ? e.by.name : "AI", text: e.text });
      else if (e.type === "lead") items.push({ type: "event", id, at: e.at, tone: "person", text: e.to === "staff" ? `${actorName(e.by)} took over` : `${actorName(e.by)} handed back to the AI` });
      else if (e.type === "event" && e.kind !== "approval_sent") items.push({ type: "event", id, at: e.at, tone: e.kind === "person_requested" ? "person" : "plain", text: e.summary });
      else if (e.type === "action") {
        const d = decisions.get(e.actionId);
        const r = results.get(e.actionId);
        const waiting = !d && (e.status === "awaiting_staff" || e.status === "awaiting_customer");
        const outcome = d ? `${d.approved ? "Approved" : "Declined"} by ${actorName(d.by)}${d.reason ? `: ${d.reason}` : ""}` : r ? r.summary : e.status === "awaiting_customer" ? "Waiting for the customer to confirm" : undefined;
        items.push({ type: "action", id, at: e.at, actionId: e.actionId, title: e.title, waiting: waiting && e.status === "awaiting_staff", outcome });
      }
    }
    // Messages waiting for approval, and what happened to earlier ones. A member of staff's own messages are already
    // on the timeline as theirs, so their gate records aren't repeated.
    const latest = convs.find((c) => c.customerId === contact.id)?.id;
    const drafts = this.#store.listApprovals({ limit: 500 }).filter((a) => (a.conversationId === conv.id || (!a.conversationId && a.contactId === contact.id && latest === conv.id)) && a.author.kind !== "staff");
    for (const a of drafts) items.push({ type: "draft", id: a.id, at: a.createdAt, draft: this.draft(a) });
    items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

    return {
      conversation: { id: conv.id, status: conv.status, lead: conv.lead, staff: conv.leadStaff?.name, attention: conv.attention },
      contact: this.contactView(contact),
      lead: this.#leadFor(contact.id),
      row, items,
      replyVia: replyChannel(contact, es),
    };
  }

  contactView(c: Customer) {
    return { id: c.id, name: displayName(c), company: c.company, phone: c.phone, email: c.email, recipientType: c.recipientType ?? "unknown" };
  }

  #leadFor(contactId: string) {
    const l = this.#store.listLeads({ limit: 500 }).find((x) => x.contactId === contactId);
    return l ? { status: l.status, summary: l.summary, sources: splitSources(l.source), updatedAt: l.updatedAt } : undefined;
  }

  // ------------------------------------------------------------------ one lead

  async lead(contactId: string) {
    const contact = this.#store.contact(contactId);
    if (!contact) return null;
    const convs = (await this.#store.listConversations({ limit: 300 })).filter((c) => c.customerId === contactId);
    const drafts = this.#store.listApprovals({ limit: 500 }).filter((a) => a.contactId === contactId && a.author.kind !== "staff").map((a) => this.draft(a));
    const followUps: { on: string; note: string }[] = [];
    for (const c of convs) {
      for (const e of await this.#store.entries(c.id)) {
        const on = e.type === "event" ? (e.data as { followUpOn?: unknown } | undefined)?.followUpOn : undefined;
        if (e.type === "event" && typeof on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(on)) followUps.push({ on, note: e.summary });
      }
    }
    followUps.sort((a, b) => a.on.localeCompare(b.on));
    return { contact: this.contactView(contact), lead: this.#leadFor(contactId), drafts, followUps, conversationId: convs[0]?.id };
  }

  // ------------------------------------------------------------------ drafts and the gate's checks

  draft(a: Approval): DraftView {
    return {
      id: a.id, status: a.status, channel: a.channel, to: a.address, subject: a.subject, body: a.body, hash: a.hash, kind: a.kind,
      author: a.author.kind === "mcp" ? "assistant" : a.author.kind, createdAt: a.createdAt,
      decidedBy: a.decidedBy ? (a.decidedBy.startsWith("policy:") ? "Approval switched off" : this.#names(a.decidedBy)) : undefined,
      decidedAt: a.decidedAt, reason: a.reason,
      checks: a.status === "pending" ? this.checks(a) : undefined,
    };
  }

  /**
   * The gate's checks as they stand now, for a person to read before deciding. For display only: approving runs the
   * real gate (src/core/gate.ts) again from scratch, so nothing here can let a message through.
   */
  checks(a: Approval): Check[] {
    const p = this.#policy();
    const s = this.#store;
    const c = s.contact(a.contactId);
    if (!c) return [{ ok: false, label: "Contact no longer exists" }];
    const out: Check[] = [];
    if (this.#paused()) out.push({ ok: false, label: "Sending is paused" });
    const addresses = [c.phone && normalisePhone(c.phone), c.email && normaliseEmail(c.email)].filter((x): x is string => !!x);
    const sup = s.isSuppressed(addresses, a.channel);
    out.push(sup ? { ok: false, label: "Opted out" } : { ok: true, label: "Not opted out" });
    const type = c.recipientType ?? "unknown";
    out.push(type === "unknown" ? { ok: false, label: "Not known if a company, so treated as a person" } : { ok: true, label: type === "company" ? "Company" : "Individual" });
    if (a.kind === "service") {
      const inbound = s.lastInboundAt(c.id);
      const fresh = inbound !== null && this.#now().getTime() - new Date(inbound).getTime() <= p.serviceWindowDays * 86_400_000;
      out.push(fresh ? { ok: true, label: "Replying to them" } : { ok: false, label: `No message from them in ${p.serviceWindowDays} days` });
    } else {
      const cs = s.consents(c.id).filter((x) => !x.revokedAt && (x.channel === a.channel || x.channel === "all") && x.source.trim());
      const best = cs.find((x) => x.basis === "consent") ?? cs[0];
      out.push(best ? { ok: true, label: BASIS[best.basis] } : { ok: false, label: "No consent record" });
      const line = p.optOut[a.channel];
      if (line) out.push(a.body.toLowerCase().includes(line.toLowerCase()) ? { ok: true, label: "Opt-out line included" } : { ok: false, label: "No opt-out line" });
    }
    const since = this.#now().toISOString().slice(0, 10) + "T00:00:00.000Z";
    const cap = a.kind === "marketing" ? p.caps.perContactPerDay : p.caps.servicePerContactPerDay;
    const used = s.releasedCount({ since, contactId: c.id, kind: a.kind });
    out.push(used < cap ? { ok: true, label: `${used} of ${cap} sent today` } : { ok: false, label: "Daily limit reached" });
    return out;
  }
}

const BASIS: Record<string, string> = { consent: "Consent on record", soft_opt_in: "Soft opt-in", legitimate_interests: "Legitimate interests", existing_customer: "Existing customer" };

const byKind = (k: string): "customer" | "ai" | "staff" | "system" => (k === "customer" || k === "ai" || k === "staff" ? k : "system");
const actorName = (a: { kind: string; name?: string }) => (a.kind === "staff" && a.name ? a.name : a.kind === "ai" ? "The AI" : a.kind === "customer" ? "The customer" : "OpenLine");

/** "Companies House; Leeds Live, 3 Nov" → two sources. */
export const splitSources = (s: string) => s.split(/\s*(?:;|\n)\s*/).map((x) => x.trim()).filter(Boolean);

/**
 * Where a member of staff's reply goes: back the way the customer last wrote. Website chat stays in the chat (the
 * visitor's open page picks it up); a phone call is answered by text.
 */
export function replyChannel(c: Customer, es: Entry[]): { channel: SendChannel | "web"; to: string } | null {
  const last = es.filter((e): e is Extract<Entry, { type: "message" }> => e.type === "message" && e.by.kind === "customer").at(-1);
  if (last?.channel === "web") return { channel: "web", to: "their website chat" };
  if (last?.channel === "email" && c.email) return { channel: "email", to: c.email };
  if (c.phone) return { channel: "sms", to: c.phone };
  if (c.email) return { channel: "email", to: c.email };
  return null;
}
