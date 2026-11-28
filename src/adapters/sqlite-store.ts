// OpenLine's store in one SQLite file.
//
// Library: node:sqlite, built into Node 24 (the repo already requires it). No native add-on to compile, no extra
// dependency to audit, and it is synchronous, which is what lets the send gate claim an approval in one atomic step.
// better-sqlite3 would be faster at scale; a front desk doesn't need that.
//
// One class implements three things: the core's `Store` port (conversations, timelines), the gate's `GateStore`
// (suppression, consent, approvals, audit) and the lead book. Append-only tables are enforced by database triggers,
// not by good behaviour: the timeline, the audit log and the suppression list refuse updates and deletes.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normaliseEmail, normalisePhone } from "../core/gate.ts";
import type {
  Approval, ApprovalStatus, AuditEvent, AuditKind, Consent, GateStore, MessageKind, NewApproval, NewAuditEvent, NewConsent, SendChannel, Suppression,
} from "../core/gate.ts";
import type { InboundEvent, InboxStore, NewInboundEvent } from "../core/inbox.ts";
import type { Store } from "../core/ports.ts";
import type { Conversation, Customer, Entry, EntryBody, Lead } from "../core/types.ts";

type Row = Record<string, string | number | null>;
type Arg = string | number | null;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY, name TEXT, ref TEXT, phone TEXT, email TEXT, web_id TEXT,
    recipient_type TEXT NOT NULL DEFAULT 'unknown', company TEXT, last_inbound_at TEXT,
    created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS contacts_phone ON contacts(phone);
  CREATE INDEX IF NOT EXISTS contacts_email ON contacts(email);
  CREATE INDEX IF NOT EXISTS contacts_web ON contacts(web_id);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contacts(id),
    lead TEXT NOT NULL DEFAULT 'ai', lead_staff TEXT, status TEXT NOT NULL DEFAULT 'open',
    attention TEXT, ai_seen INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS conversations_contact ON conversations(contact_id);

  -- The timeline only grows: entries are never edited or removed.
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id),
    at TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS entries_conversation ON entries(conversation_id, id);

  -- Every email OpenLine has seen or sent, by Message-ID. The primary key is what de-duplicates inbound mail and
  -- what threads replies (In-Reply-To / References). Only IDs and subjects are kept here; the text is in the timeline.
  CREATE TABLE IF NOT EXISTS email_messages (
    message_id TEXT PRIMARY KEY, conversation_id TEXT REFERENCES conversations(id), direction TEXT NOT NULL,
    in_reply_to TEXT, refs TEXT NOT NULL DEFAULT '[]', subject TEXT, at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS email_messages_conversation ON email_messages(conversation_id);

  -- One-click unsubscribe links in marketing email. Only a hash of the random token is kept; a token works once.
  CREATE TABLE IF NOT EXISTS unsubscribe_tokens (
    token_hash TEXT PRIMARY KEY, address TEXT NOT NULL, created_at TEXT NOT NULL, used_at TEXT);

  CREATE TABLE IF NOT EXISTS transcripts (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS model_spend (day TEXT PRIMARY KEY, usd REAL NOT NULL);

  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, contact_id TEXT NOT NULL UNIQUE REFERENCES contacts(id), status TEXT NOT NULL,
    source TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS consents (
    id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contacts(id), channel TEXT NOT NULL, basis TEXT NOT NULL,
    covers_automated_calls INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, wording TEXT, at TEXT NOT NULL, revoked_at TEXT);

  CREATE TABLE IF NOT EXISTS suppression (
    id TEXT PRIMARY KEY, value TEXT NOT NULL, channel TEXT NOT NULL, reason TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL,
    UNIQUE(value, channel));

  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, channel TEXT NOT NULL, contact_id TEXT NOT NULL REFERENCES contacts(id),
    conversation_id TEXT, address TEXT NOT NULL, subject TEXT, body TEXT NOT NULL, hash TEXT NOT NULL,
    kind TEXT NOT NULL, action_class TEXT NOT NULL, author TEXT NOT NULL,
    decided_by TEXT, decided_at TEXT, reason TEXT, result TEXT, created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status, created_at);

  -- The inbox: every inbound text or email is written here before anything acts on it, so a crash or restart can't lose
  -- it. UNIQUE(channel, provider_id) makes a provider's retry (Twilio re-posting a text) a no-op. See src/core/inbox.ts.
  CREATE TABLE IF NOT EXISTS inbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, provider_id TEXT NOT NULL, sender TEXT NOT NULL,
    text TEXT NOT NULL, meta TEXT, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    appended INTEGER NOT NULL DEFAULT 0, result TEXT, error TEXT, received_at TEXT NOT NULL, claimed_at TEXT, done_at TEXT,
    UNIQUE(channel, provider_id));
  CREATE INDEX IF NOT EXISTS inbound_events_queue ON inbound_events(status, channel, sender, id);

  -- Each row carries the hash of the row before it, so an edit anywhere breaks the chain and shows up in verifyAudit().
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
    contact_id TEXT, channel TEXT, approval_id TEXT, cost_gbp REAL, data TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS audit_release ON audit(kind, at);

  CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS entries_no_update BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'timeline is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS entries_no_delete BEFORE DELETE ON entries BEGIN SELECT RAISE(ABORT, 'timeline is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS suppression_no_update BEFORE UPDATE ON suppression BEGIN SELECT RAISE(ABORT, 'suppression list is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS suppression_no_delete BEFORE DELETE ON suppression BEGIN SELECT RAISE(ABORT, 'suppression list is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS consents_no_delete BEFORE DELETE ON consents BEGIN SELECT RAISE(ABORT, 'consent records are never deleted'); END;
`;

const newId = (prefix: string) => prefix + randomBytes(8).toString("hex"); // random: an id is a handle, not a secret, but guessing it should be pointless

export class SqliteStore implements Store, GateStore, InboxStore {
  readonly #db: DatabaseSync;
  readonly #now: () => Date;

  constructor(path: string, now: () => Date = () => new Date()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec(SCHEMA);
    this.#migrate();
    this.#now = now;
  }

  /** Columns added after the first release. CREATE TABLE IF NOT EXISTS doesn't add them to an existing file, so add them here. */
  #migrate(): void {
    const has = (table: string, col: string) => (this.#db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((r) => r.name === col);
    // A caller-chosen key that makes a proposal happen once: a re-run of the same inbound text can't queue a second reply.
    if (!has("approvals", "dedupe_key")) this.#db.exec("ALTER TABLE approvals ADD COLUMN dedupe_key TEXT");
    this.#db.exec("CREATE UNIQUE INDEX IF NOT EXISTS approvals_dedupe ON approvals(dedupe_key) WHERE dedupe_key IS NOT NULL");
  }

  close(): void {
    this.#db.close();
  }

  #iso = () => this.#now().toISOString();
  #get = (sql: string, ...a: Arg[]) => this.#db.prepare(sql).get(...a) as Row | undefined;
  #all = (sql: string, ...a: Arg[]) => this.#db.prepare(sql).all(...a) as Row[];
  #run = (sql: string, ...a: Arg[]) => this.#db.prepare(sql).run(...a);
  /** One write transaction. IMMEDIATE takes the write lock at once, so two processes can't interleave a read-then-write. */
  #tx<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.#db.exec("COMMIT");
      return r;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  // ------------------------------------------------------------------ Store: contacts

  #contact(r: Row): Customer {
    return {
      id: r.id as string, name: (r.name as string) ?? undefined, ref: (r.ref as string) ?? undefined, phone: (r.phone as string) ?? undefined,
      email: (r.email as string) ?? undefined, webId: (r.web_id as string) ?? undefined,
      recipientType: (r.recipient_type as Customer["recipientType"]) ?? "unknown", company: (r.company as string) ?? undefined,
    };
  }

  async customer(key: { phone?: string; email?: string; webId?: string; ref?: string }): Promise<Customer | null> {
    const tests: [string, string][] = [];
    if (key.phone) tests.push(["phone", normalisePhone(key.phone)]);
    if (key.email) tests.push(["email", normaliseEmail(key.email)]);
    if (key.webId) tests.push(["web_id", key.webId]);
    if (key.ref) tests.push(["ref", key.ref]);
    if (!tests.length) return null;
    const r = this.#get(`SELECT * FROM contacts WHERE ${tests.map(([c]) => `${c} = ?`).join(" OR ")} ORDER BY created_at LIMIT 1`, ...tests.map(([, v]) => v));
    return r ? this.#contact(r) : null;
  }

  async createCustomer(c: Omit<Customer, "id">): Promise<Customer> {
    const id = newId("C");
    this.#run(
      "INSERT INTO contacts (id, name, ref, phone, email, web_id, recipient_type, company, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      id, c.name ?? null, c.ref ?? null, c.phone ? normalisePhone(c.phone) : null, c.email ? normaliseEmail(c.email) : null, c.webId ?? null,
      c.recipientType ?? "unknown", c.company ?? null, this.#iso(),
    );
    return this.getCustomer(id);
  }

  async updateCustomer(id: string, patch: Partial<Omit<Customer, "id">>): Promise<Customer> {
    const cols: Record<string, Arg> = {
      name: patch.name ?? null, ref: patch.ref ?? null, phone: patch.phone ? normalisePhone(patch.phone) : null,
      email: patch.email ? normaliseEmail(patch.email) : null, web_id: patch.webId ?? null,
      recipient_type: patch.recipientType ?? null, company: patch.company ?? null,
    };
    const map: Record<string, keyof typeof patch> = { name: "name", ref: "ref", phone: "phone", email: "email", web_id: "webId", recipient_type: "recipientType", company: "company" };
    const keys = Object.keys(cols).filter((c) => map[c] in patch && patch[map[c]] !== undefined);
    if (keys.length) this.#run(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => cols[k]), id);
    return this.getCustomer(id);
  }

  async getCustomer(id: string): Promise<Customer> {
    const r = this.#get("SELECT * FROM contacts WHERE id = ?", id);
    if (!r) throw new Error("No such customer");
    return this.#contact(r);
  }

  // ------------------------------------------------------------------ Store: conversations

  #conversation(r: Row): Conversation {
    return {
      id: r.id as string, customerId: r.contact_id as string, lead: r.lead as "ai" | "staff",
      leadStaff: r.lead_staff ? JSON.parse(r.lead_staff as string) : undefined, status: r.status as "open" | "closed",
      attention: (r.attention as string) ?? undefined, aiSeen: r.ai_seen as number, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
    };
  }

  async openConversation(customerId: string): Promise<Conversation | null> {
    const r = this.#get("SELECT * FROM conversations WHERE contact_id = ? AND status = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1", customerId);
    return r ? this.#conversation(r) : null;
  }

  async createConversation(customerId: string): Promise<Conversation> {
    const id = newId("V");
    const t = this.#iso();
    this.#run("INSERT INTO conversations (id, contact_id, created_at, updated_at) VALUES (?,?,?,?)", id, customerId, t, t);
    return this.getConversation(id);
  }

  async getConversation(id: string): Promise<Conversation> {
    const r = this.#get("SELECT * FROM conversations WHERE id = ?", id);
    if (!r) throw new Error("No such conversation");
    return this.#conversation(r);
  }

  async updateConversation(id: string, patch: Partial<Pick<Conversation, "lead" | "leadStaff" | "status" | "attention" | "aiSeen">>): Promise<Conversation> {
    const cols: Record<string, Arg> = {
      lead: patch.lead ?? null, lead_staff: patch.leadStaff ? JSON.stringify(patch.leadStaff) : null,
      status: patch.status ?? null, attention: patch.attention ?? null, ai_seen: patch.aiSeen ?? null,
    };
    const map: Record<string, keyof typeof patch> = { lead: "lead", lead_staff: "leadStaff", status: "status", attention: "attention", ai_seen: "aiSeen" };
    // A key present with value undefined means "clear it" (as in the memory store), so test for the key, not the value.
    const keys = Object.keys(cols).filter((c) => map[c] in patch);
    this.#run(`UPDATE conversations SET ${[...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ")} WHERE id = ?`, ...keys.map((k) => cols[k]), this.#iso(), id);
    return this.getConversation(id);
  }

  async listConversations(opts: { status?: "open" | "closed"; limit?: number } = {}): Promise<Conversation[]> {
    const rows = opts.status
      ? this.#all("SELECT * FROM conversations WHERE status = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?", opts.status, opts.limit ?? 100)
      : this.#all("SELECT * FROM conversations ORDER BY updated_at DESC, rowid DESC LIMIT ?", opts.limit ?? 100);
    return rows.map((r) => this.#conversation(r));
  }

  async append(conversationId: string, body: EntryBody): Promise<Entry> {
    const at = this.#iso();
    const res = this.#tx(() => {
      if (!this.#get("SELECT 1 AS x FROM conversations WHERE id = ?", conversationId)) throw new Error("No such conversation");
      const r = this.#run("INSERT INTO entries (conversation_id, at, body) VALUES (?,?,?)", conversationId, at, JSON.stringify(body));
      this.#run("UPDATE conversations SET updated_at = ? WHERE id = ?", at, conversationId);
      return r;
    });
    return { ...structuredClone(body), id: Number(res.lastInsertRowid), conversationId, at } as Entry;
  }

  async entries(conversationId: string, afterId = 0): Promise<Entry[]> {
    if (!this.#get("SELECT 1 AS x FROM conversations WHERE id = ?", conversationId)) throw new Error("No such conversation");
    return this.#all("SELECT * FROM entries WHERE conversation_id = ? AND id > ? ORDER BY id", conversationId, afterId).map(
      (r) => ({ ...JSON.parse(r.body as string), id: r.id as number, conversationId, at: r.at as string }) as Entry,
    );
  }

  async transcript(conversationId: string): Promise<unknown[]> {
    const r = this.#get("SELECT body FROM transcripts WHERE conversation_id = ?", conversationId);
    return r ? JSON.parse(r.body as string) : [];
  }

  async saveTranscript(conversationId: string, transcript: unknown[]): Promise<void> {
    this.#run("INSERT INTO transcripts (conversation_id, body) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET body = excluded.body", conversationId, JSON.stringify(transcript));
  }

  async addSpend(usd: number): Promise<void> {
    this.#run("INSERT INTO model_spend (day, usd) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd", this.#iso().slice(0, 10), usd);
  }

  async spendToday(): Promise<number> {
    return (this.#get("SELECT usd FROM model_spend WHERE day = ?", this.#iso().slice(0, 10))?.usd as number | undefined) ?? 0;
  }

  // ------------------------------------------------------------------ leads, consent, inbound

  recordInbound(contactId: string, _channel: string): void {
    this.#run("UPDATE contacts SET last_inbound_at = ? WHERE id = ?", this.#iso(), contactId);
  }

  // ------------------------------------------------------------------ email threading

  /** First sight of a Message-ID wins: true once, false for every repeat. This is the de-duplication for inbound mail. */
  claimEmail(messageId: string, direction: "in" | "out"): boolean {
    return Number(this.#run("INSERT OR IGNORE INTO email_messages (message_id, direction, at) VALUES (?,?,?)", messageId, direction, this.#iso()).changes) === 1;
  }

  /** Files a claimed message under its conversation, with the headers later replies need to thread onto it. */
  attachEmail(messageId: string, e: { conversationId: string; inReplyTo?: string; references: string[]; subject?: string }): void {
    this.#run("UPDATE email_messages SET conversation_id = ?, in_reply_to = ?, refs = ?, subject = ? WHERE message_id = ?", e.conversationId, e.inReplyTo ?? null, JSON.stringify(e.references), e.subject ?? null, messageId);
  }

  /** The conversation any of these Message-IDs belongs to (the first that is known), for threading an inbound reply. */
  emailConversation(messageIds: string[]): string | null {
    for (const id of messageIds) {
      const c = this.#get("SELECT conversation_id FROM email_messages WHERE message_id = ? AND conversation_id IS NOT NULL", id)?.conversation_id as string | undefined;
      if (c) return c;
    }
    return null;
  }

  /** What an outgoing email in this conversation must say to land in the same thread: reply to the newest message. */
  emailThread(conversationId: string): { parentId: string; references: string[]; subject?: string } | null {
    const last = this.#get("SELECT * FROM email_messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1", conversationId);
    if (!last) return null;
    const subject = (this.#get("SELECT subject FROM email_messages WHERE conversation_id = ? AND subject IS NOT NULL ORDER BY rowid DESC LIMIT 1", conversationId)?.subject as string | undefined) ?? undefined;
    const parentRefs = JSON.parse(last.refs as string) as string[];
    return { parentId: last.message_id as string, references: [...parentRefs, last.message_id as string].slice(-20), subject };
  }

  /** A new unguessable unsubscribe token for this address (32 random bytes; only its SHA-256 is stored). */
  createUnsubscribeToken(address: string): string {
    const token = randomBytes(32).toString("base64url");
    this.#run("INSERT INTO unsubscribe_tokens (token_hash, address, created_at) VALUES (?,?,?)", createHash("sha256").update(token).digest("hex"), normaliseEmail(address), this.#iso());
    return token;
  }

  /** Whose token this is, without using it (the confirm page). Null if unknown or already used. */
  peekUnsubscribeToken(token: string): string | null {
    return (this.#get("SELECT address FROM unsubscribe_tokens WHERE token_hash = ? AND used_at IS NULL", createHash("sha256").update(token).digest("hex"))?.address as string | undefined) ?? null;
  }

  /** Uses the token: its address once, and null on every later try. One atomic UPDATE, so two clicks can't both win. */
  redeemUnsubscribeToken(token: string): string | null {
    const hash = createHash("sha256").update(token).digest("hex");
    const r = this.#run("UPDATE unsubscribe_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL", this.#iso(), hash);
    return Number(r.changes) === 1 ? (this.#get("SELECT address FROM unsubscribe_tokens WHERE token_hash = ?", hash)!.address as string) : null;
  }

  #lead(r: Row): Lead {
    return { id: r.id as string, contactId: r.contact_id as string, status: r.status as Lead["status"], source: r.source as string, summary: r.summary as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string };
  }

  upsertLead(contactId: string, patch: { status?: Lead["status"]; source?: string; summary?: string }): Lead {
    const t = this.#iso();
    const existing = this.#get("SELECT * FROM leads WHERE contact_id = ?", contactId);
    if (!existing) {
      const id = newId("L");
      this.#run("INSERT INTO leads (id, contact_id, status, source, summary, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", id, contactId, patch.status ?? "new", patch.source ?? "unknown", patch.summary ?? "", t, t);
      return this.#lead(this.#get("SELECT * FROM leads WHERE id = ?", id)!);
    }
    this.#run("UPDATE leads SET status = ?, source = ?, summary = ?, updated_at = ? WHERE id = ?", patch.status ?? (existing.status as string), patch.source ?? (existing.source as string), patch.summary ?? (existing.summary as string), t, existing.id as string);
    return this.#lead(this.#get("SELECT * FROM leads WHERE id = ?", existing.id as string)!);
  }

  listLeads(opts: { status?: Lead["status"]; limit?: number } = {}): (Lead & { contact: Customer })[] {
    const rows = opts.status
      ? this.#all("SELECT * FROM leads WHERE status = ? ORDER BY updated_at DESC LIMIT ?", opts.status, opts.limit ?? 100)
      : this.#all("SELECT * FROM leads ORDER BY updated_at DESC LIMIT ?", opts.limit ?? 100);
    return rows.map((r) => ({ ...this.#lead(r), contact: this.contact(r.contact_id as string)! }));
  }

  recordConsent(c: NewConsent): Consent {
    if (!c.source.trim()) throw new Error("A consent record needs a source.");
    const id = newId("K");
    const at = c.at ?? this.#iso();
    this.#run("INSERT INTO consents (id, contact_id, channel, basis, covers_automated_calls, source, wording, at) VALUES (?,?,?,?,?,?,?,?)", id, c.contactId, c.channel, c.basis, c.coversAutomatedCalls ? 1 : 0, c.source, c.wording ?? null, at);
    this.audit({ kind: "consent", actor: "system", contactId: c.contactId, data: { id, channel: c.channel, basis: c.basis, source: c.source } });
    return this.consents(c.contactId).find((x) => x.id === id)!;
  }

  revokeConsent(consentId: string): void {
    this.#run("UPDATE consents SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", this.#iso(), consentId);
  }

  /** Every rejection with its reason: the raw material for the local playbook. */
  rejections(limit = 100): { approvalId: string; channel: SendChannel; kind: MessageKind; body: string; reason: string; at: string }[] {
    return this.#all("SELECT * FROM approvals WHERE status = 'rejected' ORDER BY decided_at DESC LIMIT ?", limit).map((r) => ({
      approvalId: r.id as string, channel: r.channel as SendChannel, kind: r.kind as MessageKind, body: r.body as string, reason: (r.reason as string) ?? "", at: r.decided_at as string,
    }));
  }

  // ------------------------------------------------------------------ InboxStore (src/core/inbox.ts)

  #inbound(r: Row): InboundEvent {
    return {
      id: r.id as number, channel: r.channel as InboundEvent["channel"], providerId: r.provider_id as string, sender: r.sender as string,
      text: r.text as string, meta: r.meta ? JSON.parse(r.meta as string) : undefined, status: r.status as InboundEvent["status"],
      attempts: r.attempts as number, appended: r.appended === 1, result: (r.result as string) ?? undefined, error: (r.error as string) ?? undefined,
      receivedAt: r.received_at as string,
    };
  }

  addInbound(e: NewInboundEvent): InboundEvent | null {
    const r = this.#run(
      "INSERT OR IGNORE INTO inbound_events (channel, provider_id, sender, text, meta, status, received_at) VALUES (?,?,?,?,?,'pending',?)",
      e.channel, e.providerId, e.sender, e.text, e.meta === undefined ? null : JSON.stringify(e.meta), this.#iso(),
    );
    if (Number(r.changes) !== 1) return null;
    return this.#inbound(this.#get("SELECT * FROM inbound_events WHERE id = ?", Number(r.lastInsertRowid))!);
  }

  hasInbound(channel: InboundEvent["channel"], providerId: string): boolean {
    return this.#get("SELECT 1 AS x FROM inbound_events WHERE channel = ? AND provider_id = ?", channel, providerId) !== undefined;
  }

  getInbound(id: number): InboundEvent | null {
    const r = this.#get("SELECT * FROM inbound_events WHERE id = ?", id);
    return r ? this.#inbound(r) : null;
  }

  claimInbound(channel: InboundEvent["channel"], sender: string): InboundEvent[] {
    // One transaction: the rows read are the rows marked, so two workers can never claim the same event.
    return this.#tx(() => {
      const rows = this.#all("SELECT * FROM inbound_events WHERE status = 'pending' AND channel = ? AND sender = ? ORDER BY id", channel, sender);
      for (const r of rows) this.#run("UPDATE inbound_events SET status = 'processing', attempts = attempts + 1, claimed_at = ? WHERE id = ?", this.#iso(), r.id);
      return rows.map((r) => this.#inbound({ ...r, status: "processing", attempts: (r.attempts as number) + 1 }));
    });
  }

  markInboundAppended(ids: number[]): void {
    for (const id of ids) this.#run("UPDATE inbound_events SET appended = 1 WHERE id = ?", id);
  }

  finishInbound(id: number, status: "done" | "pending" | "failed", o: { result?: string; error?: string } = {}): void {
    this.#run(
      "UPDATE inbound_events SET status = ?, result = ?, error = ?, done_at = ? WHERE id = ? AND status = 'processing'",
      status, o.result ?? null, o.error?.slice(0, 500) ?? null, status === "pending" ? null : this.#iso(), id,
    );
  }

  requeueInterrupted(): number {
    return Number(this.#run("UPDATE inbound_events SET status = 'pending' WHERE status = 'processing'").changes);
  }

  pendingSenders(): { channel: InboundEvent["channel"]; sender: string }[] {
    return this.#all("SELECT DISTINCT channel, sender FROM inbound_events WHERE status = 'pending'").map((r) => ({ channel: r.channel as InboundEvent["channel"], sender: r.sender as string }));
  }

  // ------------------------------------------------------------------ GateStore

  contact(id: string): Customer | null {
    const r = this.#get("SELECT * FROM contacts WHERE id = ?", id);
    return r ? this.#contact(r) : null;
  }

  conversationContact(conversationId: string): string | null {
    return (this.#get("SELECT contact_id FROM conversations WHERE id = ?", conversationId)?.contact_id as string | undefined) ?? null;
  }

  lastInboundAt(contactId: string): string | null {
    return (this.#get("SELECT last_inbound_at FROM contacts WHERE id = ?", contactId)?.last_inbound_at as string | null | undefined) ?? null;
  }

  isSuppressed(addresses: string[], channel: SendChannel): Suppression | null {
    if (!addresses.length) return null;
    const r = this.#get(`SELECT * FROM suppression WHERE value IN (${addresses.map(() => "?").join(",")}) AND channel IN (?, 'all') LIMIT 1`, ...addresses, channel);
    return r ? { id: r.id as string, value: r.value as string, channel: r.channel as Suppression["channel"], reason: r.reason as string, source: r.source as string, at: r.at as string } : null;
  }

  suppress(s: { value: string; channel: SendChannel | "all"; reason: string; source: string }): void {
    this.#run("INSERT OR IGNORE INTO suppression (id, value, channel, reason, source, at) VALUES (?,?,?,?,?,?)", newId("S"), s.value, s.channel, s.reason, s.source, this.#iso());
  }

  consents(contactId: string): Consent[] {
    return this.#all("SELECT * FROM consents WHERE contact_id = ? ORDER BY at", contactId).map((r) => ({
      id: r.id as string, contactId: r.contact_id as string, channel: r.channel as Consent["channel"], basis: r.basis as Consent["basis"],
      coversAutomatedCalls: r.covers_automated_calls === 1, source: r.source as string, wording: (r.wording as string) ?? undefined, at: r.at as string, revokedAt: (r.revoked_at as string) ?? undefined,
    }));
  }

  releasedCount(q: { since: string; contactId?: string; channel?: SendChannel; kind?: MessageKind }): number {
    const where = ["kind = 'release'", "at >= ?"];
    const args: Arg[] = [q.since];
    if (q.contactId) { where.push("contact_id = ?"); args.push(q.contactId); }
    if (q.channel) { where.push("channel = ?"); args.push(q.channel); }
    if (q.kind) { where.push("json_extract(data, '$.kind') = ?"); args.push(q.kind); }
    return this.#get(`SELECT COUNT(*) AS n FROM audit WHERE ${where.join(" AND ")}`, ...args)!.n as number;
  }

  hasAiMessage(contactId: string, channel: SendChannel): boolean {
    return this.#get("SELECT 1 AS x FROM approvals WHERE contact_id = ? AND channel = ? AND status NOT IN ('rejected','blocked','failed') AND json_extract(author,'$.kind') IN ('ai','mcp') LIMIT 1", contactId, channel) !== undefined;
  }

  releasedSpend(since: string): number {
    return (this.#get("SELECT COALESCE(SUM(cost_gbp), 0) AS s FROM audit WHERE kind = 'release' AND at >= ?", since)!.s as number) ?? 0;
  }

  #approval(r: Row): Approval {
    return {
      id: r.id as string, status: r.status as ApprovalStatus, channel: r.channel as SendChannel, contactId: r.contact_id as string,
      conversationId: (r.conversation_id as string) ?? undefined, address: r.address as string, subject: (r.subject as string) ?? undefined,
      body: r.body as string, hash: r.hash as string, kind: r.kind as MessageKind, actionClass: r.action_class as Approval["actionClass"],
      author: JSON.parse(r.author as string), decidedBy: (r.decided_by as string) ?? undefined, decidedAt: (r.decided_at as string) ?? undefined,
      reason: (r.reason as string) ?? undefined, result: r.result ? JSON.parse(r.result as string) : undefined, createdAt: r.created_at as string,
      dedupeKey: (r.dedupe_key as string) ?? undefined,
    };
  }

  createApproval(a: NewApproval): Approval {
    const id = newId("A");
    const t = this.#iso();
    this.#run(
      "INSERT INTO approvals (id, status, channel, contact_id, conversation_id, address, subject, body, hash, kind, action_class, author, decided_by, decided_at, created_at, dedupe_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, a.status, a.channel, a.contactId, a.conversationId ?? null, a.address, a.subject ?? null, a.body, a.hash, a.kind, a.actionClass, JSON.stringify(a.author),
      a.decidedBy ?? null, a.decidedBy ? t : null, t, a.dedupeKey ?? null,
    );
    return this.getApproval(id)!;
  }

  approvalByKey(dedupeKey: string): Approval | null {
    const r = this.#get("SELECT * FROM approvals WHERE dedupe_key = ?", dedupeKey);
    return r ? this.#approval(r) : null;
  }

  getApproval(id: string): Approval | null {
    const r = this.#get("SELECT * FROM approvals WHERE id = ?", id);
    return r ? this.#approval(r) : null;
  }

  listApprovals(q: { status?: ApprovalStatus; limit?: number } = {}): Approval[] {
    const rows = q.status
      ? this.#all("SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC, rowid DESC LIMIT ?", q.status, q.limit ?? 100)
      : this.#all("SELECT * FROM approvals ORDER BY created_at DESC, rowid DESC LIMIT ?", q.limit ?? 100);
    return rows.map((r) => this.#approval(r));
  }

  claimApproval(id: string, by: string): boolean {
    // The WHERE clause is the lock: of two callers, only one sees status = 'pending' and changes a row.
    return Number(this.#run("UPDATE approvals SET status = 'sending', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'", by, this.#iso(), id).changes) === 1;
  }

  finishApproval(id: string, status: "sent" | "failed" | "approved_manual" | "blocked", result?: unknown): void {
    this.#run(
      "UPDATE approvals SET status = ?, result = ? WHERE id = ? AND (status IN ('sending','pending') OR (status = 'failed' AND json_extract(result, '$.uncertain') = 1))",
      status, result === undefined ? null : JSON.stringify(result), id,
    );
  }

  stuckSending(before: string): Approval[] {
    // decided_at is when the row entered "sending" (set by createApproval for an allowed send, and by claimApproval).
    return this.#all("SELECT * FROM approvals WHERE status = 'sending' AND COALESCE(decided_at, created_at) < ? ORDER BY created_at", before).map((r) => this.#approval(r));
  }

  rejectApproval(id: string, by: string, reason: string): boolean {
    return Number(this.#run("UPDATE approvals SET status = 'rejected', decided_by = ?, decided_at = ?, reason = ? WHERE id = ? AND status = 'pending'", by, this.#iso(), reason, id).changes) === 1;
  }

  audit(e: NewAuditEvent): AuditEvent {
    const at = this.#iso();
    return this.#tx(() => {
      const prev = (this.#get("SELECT hash FROM audit ORDER BY id DESC LIMIT 1")?.hash as string | undefined) ?? "";
      const data = e.data === undefined ? null : JSON.stringify(e.data);
      const hash = auditHash(prev, [at, e.kind, e.actor, e.contactId ?? null, e.channel ?? null, e.approvalId ?? null, e.costGbp ?? null, data]);
      const r = this.#run(
        "INSERT INTO audit (at, kind, actor, contact_id, channel, approval_id, cost_gbp, data, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?)",
        at, e.kind, e.actor, e.contactId ?? null, e.channel ?? null, e.approvalId ?? null, e.costGbp ?? null, data, prev, hash,
      );
      return { ...e, id: Number(r.lastInsertRowid), at, prevHash: prev, hash };
    });
  }

  hasAudit(kind: AuditKind, approvalId: string, data: Record<string, string | number | boolean> = {}): boolean {
    const where = ["kind = ?", "approval_id = ?"];
    const args: Arg[] = [kind, approvalId];
    for (const [k, v] of Object.entries(data)) {
      if (!/^\w+$/.test(k)) throw new Error("bad audit field name");
      where.push(`json_extract(data, '$.${k}') = ?`);
      args.push(typeof v === "boolean" ? Number(v) : v); // JSON true reads back from SQLite as 1
    }
    return this.#get(`SELECT 1 AS x FROM audit WHERE ${where.join(" AND ")} LIMIT 1`, ...args) !== undefined;
  }

  auditLog(q: { limit?: number; contactId?: string } = {}): AuditEvent[] {
    const rows = q.contactId
      ? this.#all("SELECT * FROM audit WHERE contact_id = ? ORDER BY id DESC LIMIT ?", q.contactId, q.limit ?? 100)
      : this.#all("SELECT * FROM audit ORDER BY id DESC LIMIT ?", q.limit ?? 100);
    return rows.reverse().map(auditRow);
  }

  /** Walks the whole chain. Returns the id of the first row that doesn't match its hash, or null if the log is intact. */
  verifyAudit(): number | null {
    let prev = "";
    for (const r of this.#all("SELECT * FROM audit ORDER BY id")) {
      const e = auditRow(r);
      const data = e.data === undefined ? null : JSON.stringify(e.data);
      if (e.prevHash !== prev || e.hash !== auditHash(prev, [e.at, e.kind, e.actor, e.contactId ?? null, e.channel ?? null, e.approvalId ?? null, e.costGbp ?? null, data])) return e.id;
      prev = e.hash;
    }
    return null;
  }

  /** For tests and tools that need to look at raw rows. Not used by the gate. */
  rawAll(sql: string, ...a: Arg[]): Row[] {
    return this.#all(sql, ...a);
  }
  rawRun(sql: string, ...a: Arg[]): void {
    this.#run(sql, ...a);
  }
}

const auditHash = (prev: string, parts: unknown[]) => createHash("sha256").update(prev + JSON.stringify(parts)).digest("hex");

function auditRow(r: Row): AuditEvent {
  return {
    id: r.id as number, at: r.at as string, kind: r.kind as AuditEvent["kind"], actor: r.actor as string, contactId: (r.contact_id as string) ?? undefined,
    channel: (r.channel as SendChannel) ?? undefined, approvalId: (r.approval_id as string) ?? undefined, costGbp: (r.cost_gbp as number) ?? undefined,
    data: r.data ? JSON.parse(r.data as string) : undefined, prevHash: r.prev_hash as string, hash: r.hash as string,
  };
}
