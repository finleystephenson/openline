// The send gate: the one place anything leaves OpenLine for a real person (email, text, call, WhatsApp).
// Read docs/adr/0001-send-gate.md and docs/THREAT_MODEL.md first.
//
// The rule this file exists to keep: OpenLine stays safe even if the AI model is fully fooled. So the model can only
// PROPOSE a message. This code decides, and the transports (the things that really send) are private fields of
// SendGate: nothing outside this class can reach them, so there is no way to send that skips the checks.
//
// The `approvals` table is also the outbox. Every message is a row before any transport is called, and a row moves
// pending -> sending -> sent | failed | approved_manual | blocked. Sends are at most once: nothing is ever re-sent
// automatically, because a provider that took the message and then lost the connection looks the same as one that
// never got it. So a send that times out, or a row a crashed process left in "sending", becomes "failed" with
// `uncertain: true` and a reason a person can act on (recoverStuckSends), never a silent retry.

import { scrubHumanClaims, withDisclosure, withEmailSignOff, withStaffSignOff } from "./disclosure.ts";
import { createHash } from "node:crypto";
import type { Customer } from "./types.ts";

export type SendChannel = "email" | "sms" | "call" | "whatsapp";
export type RecipientType = "company" | "individual" | "unknown";
export type MessageKind = "service" | "marketing";
/** What the business switches approval on or off for. Calls are always their own class. */
export type ActionClass = "reply" | "outreach" | "call";
/** Who wrote the proposal. Only "staff" is a person; the others are software, and all of them can be fooled. */
export type Author = { kind: "ai" } | { kind: "mcp" } | { kind: "system" } | { kind: "staff"; id: string; name: string };
export type Human = Extract<Author, { kind: "staff" }>;
/**
 * Software acting for a named person: the MCP connector acting for its operator. It can ask a person to approve and
 * it can reject (stopping a message is always safe), but it can never approve. The audit log names both, so it
 * never says a person decided what an assistant did.
 */
export type Agent = { kind: "agent"; id: string; onBehalfOf: string };

export type OutboundRequest = {
  channel: SendChannel;
  /** The recipient is always a stored contact. There is deliberately no free-form address field to be tricked into. */
  contactId: string;
  conversationId?: string;
  /** What the proposer says it is. Ignored where it matters: code decides service or marketing (see #evaluate). */
  kind: MessageKind;
  subject?: string;
  body: string;
  author: Author;
  /** Calls are made by an AI voice here, so they count as automated unless a caller says otherwise. */
  automated?: boolean;
  /** Never send, even if the business has approval off. Used for assistants that hold no "send" permission. */
  queueOnly?: boolean;
  /** Which integration asked (a gate API key's name). Only ever a label in the audit log, never a permission. */
  via?: string;
  /**
   * Makes the proposal happen at most once: a second proposal with the same key returns the first one ("duplicate")
   * and sends nothing. The inbox uses the inbound event's id, so re-running an interrupted turn can't reply twice.
   */
  dedupeKey?: string;
};

export type Reason = { code: string; message: string };

export type GateDecision = {
  outcome: "allow" | "needs_approval" | "block";
  reasons: Reason[];
  /** Non-blocking things the proposer should know (for example "treated as marketing"). */
  notes: string[];
  kind: MessageKind;
  actionClass: ActionClass;
  recipientType: RecipientType;
  address?: string;
  /** The text that would be sent: the proposal plus, for marketing, the opt-out line. */
  body: string;
};

export type Consent = {
  id: string;
  contactId: string;
  channel: SendChannel | "all";
  basis: "consent" | "soft_opt_in" | "legitimate_interests" | "existing_customer";
  /** Consent that specifically covers automated (recorded or AI-voiced) calls. */
  coversAutomatedCalls?: boolean;
  /** Where it came from (a form URL, "phone, 3 Nov"). Required: an unsourced consent record is not evidence. */
  source: string;
  wording?: string;
  at: string;
  revokedAt?: string;
};
export type NewConsent = Omit<Consent, "id" | "at" | "revokedAt"> & { at?: string };

export type Suppression = { id: string; value: string; channel: SendChannel | "all"; reason: string; source: string; at: string };

export type ApprovalStatus = "pending" | "sending" | "sent" | "failed" | "approved_manual" | "rejected" | "blocked";
export type Approval = {
  id: string;
  status: ApprovalStatus;
  channel: SendChannel;
  contactId: string;
  conversationId?: string;
  address: string;
  subject?: string;
  body: string;
  /** SHA-256 of channel, address, subject and body. Approval is only valid for exactly this. */
  hash: string;
  kind: MessageKind;
  actionClass: ActionClass;
  author: Author;
  decidedBy?: string;
  decidedAt?: string;
  /** For rejections: why. Kept for local learning. */
  reason?: string;
  result?: unknown;
  createdAt: string;
  dedupeKey?: string;
};
export type NewApproval = Omit<Approval, "id" | "createdAt" | "status" | "decidedAt" | "reason" | "result"> & { status: "pending" | "sending" };

export type AuditKind =
  | "check" | "blocked" | "pending_approval" | "release" | "sent" | "failed" | "no_transport" | "rejected"
  | "agent_request" | "external_send" | "approve_refused" | "opt_out" | "consent" | "staff_notice" | "claimed_human" | "takeover" | "hand_back"
  | "email_ignored" // an inbound email that was not answered, with the reason (auto-reply, unverified sender, too large...)
  | "staff_action" // something a person did in the staff workspace (src/staff), with their name
  | "approval_requested"; // an assistant asked a person (by text) to approve a queued message
export type NewAuditEvent = { kind: AuditKind; actor: string; contactId?: string; channel?: SendChannel; approvalId?: string; costGbp?: number; data?: unknown };
export type AuditEvent = NewAuditEvent & { id: number; at: string; prevHash: string; hash: string };

/** What the gate needs from storage. Synchronous on purpose: a claim must be one atomic step, not a race across awaits. */
export interface GateStore {
  contact(id: string): Customer | null;
  conversationContact(conversationId: string): string | null;
  lastInboundAt(contactId: string): string | null;
  /** The suppression entry that covers any of these addresses on this channel, if one does. */
  isSuppressed(addresses: string[], channel: SendChannel): Suppression | null;
  suppress(s: { value: string; channel: SendChannel | "all"; reason: string; source: string }): void;
  consents(contactId: string): Consent[];
  /** Counts messages released since a time, from the audit log (not from anything the proposer says). */
  releasedCount(q: { since: string; contactId?: string; channel?: SendChannel; kind?: MessageKind }): number;
  releasedSpend(since: string): number;
  /** Has an AI-written message to this contact on this channel already been sent or queued? */
  hasAiMessage(contactId: string, channel: SendChannel): boolean;
  /** Throws if `dedupeKey` is already used (a unique index), so of two racing proposals only one is created. */
  createApproval(a: NewApproval): Approval;
  getApproval(id: string): Approval | null;
  approvalByKey(dedupeKey: string): Approval | null;
  listApprovals(q?: { status?: ApprovalStatus; limit?: number }): Approval[];
  /** pending -> sending, once. Returns false if someone else already took it. */
  claimApproval(id: string, by: string): boolean;
  /**
   * sending -> a final state. Also allowed on a row marked failed with `uncertain: true`, so a provider's late answer
   * can record what really happened. Never touches any other finished row.
   */
  finishApproval(id: string, status: "sent" | "failed" | "approved_manual" | "blocked", result?: unknown): void;
  /** Rows in "sending" whose send began before this time: left by a process that stopped mid-send. */
  stuckSending(before: string): Approval[];
  /** pending -> rejected, once. Returns false if it wasn't pending. */
  rejectApproval(id: string, by: string, reason: string): boolean;
  audit(e: NewAuditEvent): AuditEvent;
  /** Is there an audit row of this kind for this approval, whose data has these values? */
  hasAudit(kind: AuditKind, approvalId: string, data?: Record<string, string | number | boolean>): boolean;
}

export type TpsResult = "registered" | "clear" | "unknown";
/** Look a number up on the TPS and CTPS. Plug in a real lookup; the default says "unknown", which blocks marketing calls. */
export type TpsCheck = (number: string, recipientType: RecipientType) => Promise<TpsResult>;

/**
 * `conversationId` and `kind` are there so the email transport can thread the message and add List-Unsubscribe to
 * marketing; `automated` says software wrote it (so it can carry Auto-Submitted). All three come from the gate, not the proposer.
 */
export type Transport = (msg: { to: string; body: string; subject?: string; conversationId?: string; kind?: MessageKind; automated?: boolean }) => Promise<{ ok: true; id?: string } | { ok: false; error: string }>;

export type GatePolicy = {
  channels: Record<SendChannel, { enabled: boolean }>;
  /** "required": a person approves the exact text first. "off": the business has chosen to let it send. */
  approval: Record<ActionClass, "required" | "off">;
  caps: { perContactPerDay: number; servicePerContactPerDay: number; perChannelPerDay: number; perBusinessPerDay: number; spendPerDayGbp: number };
  /** A message is service (not marketing) only if the contact wrote to us within this many days. */
  serviceWindowDays: number;
  /** Who is sending. Marketing messages must say. */
  sender: { name: string; address?: string };
  /** The line marketing messages must carry. Calls have none: the caller says it aloud. */
  optOut: Partial<Record<SendChannel, string>>;
  autoAppendOptOut: boolean;
  /** Rough cost of one message, for the spend cap. Assumptions, not live prices. */
  costGbp: Record<SendChannel, number>;
  /** Who the AI says it is. The name defaults to the sender's; the wording can change but the line can't be removed. */
  disclosure: { business: string; template?: string };
};

export function defaultPolicy(over: { sender?: Partial<GatePolicy["sender"]> } & Partial<Omit<GatePolicy, "sender">> = {}): GatePolicy {
  const base: GatePolicy = {
    channels: { email: { enabled: true }, sms: { enabled: true }, call: { enabled: true }, whatsapp: { enabled: false } },
    approval: { reply: "required", outreach: "required", call: "required" },
    caps: { perContactPerDay: 3, servicePerContactPerDay: 40, perChannelPerDay: 200, perBusinessPerDay: 500, spendPerDayGbp: 10 },
    serviceWindowDays: 7,
    sender: { name: "" },
    optOut: { sms: "Reply STOP to opt out.", email: "To stop hearing from us, reply STOP.", whatsapp: "Reply STOP to opt out." },
    autoAppendOptOut: true,
    costGbp: { sms: 0.05, call: 0.2, email: 0, whatsapp: 0.05 },
    disclosure: { business: "this business" },
  };
  // A key present with value undefined (an unset setting) must not wipe out its default.
  const given = Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined));
  return {
    ...base,
    ...given,
    sender: { ...base.sender, ...over.sender },
    channels: { ...base.channels, ...over.channels },
    approval: { ...base.approval, ...over.approval },
    caps: { ...base.caps, ...over.caps },
    optOut: { ...base.optOut, ...over.optOut },
    costGbp: { ...base.costGbp, ...over.costGbp },
    disclosure: { business: over.disclosure?.business || over.sender?.name || base.disclosure.business, template: over.disclosure?.template },
  };
}

export class GateError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type ProposeResult =
  | { status: "blocked"; decision: GateDecision }
  | { status: "pending_approval"; decision: GateDecision; approval: Approval }
  // Proposed before under the same dedupeKey: nothing new was created or sent. `approval` is the first proposal.
  | { status: "duplicate"; approval: Approval }
  | SendOutcome;
export type SendOutcome =
  | { status: "sent"; approval: Approval }
  | { status: "failed"; approval: Approval; error: string }
  // No transport for this channel here (email, usually): the approved text is for the user's own tool to send.
  | { status: "approved_manual"; approval: Approval }
  | { status: "blocked"; decision: GateDecision };

export type SendGateOptions = {
  store: GateStore;
  policy: GatePolicy;
  transports: Partial<Record<SendChannel, Transport>>;
  tps?: TpsCheck;
  clock?: () => Date;
  /** The owner's kill switch: while true, nothing is sent. */
  paused?: () => boolean;
  /** Numbers for notifyStaff. Configuration only, never chosen by the model. */
  staffNumbers?: string[];
  /** How long a transport may take before the send is treated as uncertain. Default SEND_TIMEOUT_MS. */
  sendTimeoutMs?: number;
};

/** The longest a transport call may take. After this the send is recorded as uncertain (it may still have gone). */
export const SEND_TIMEOUT_MS = 60_000;
/** The reason on a send that may or may not have reached the person. Shown to staff; nothing re-sends it. */
export const UNCERTAIN_SEND = "OpenLine stopped waiting while this was being sent, so it may or may not have reached them. It was not sent again. Check the provider's log (Twilio, your mail server) before sending it yourself.";

export function payloadHash(p: { channel: SendChannel; address: string; subject?: string; body: string }): string {
  return createHash("sha256").update(JSON.stringify([p.channel, p.address, p.subject ?? "", p.body])).digest("hex");
}

/** One canonical form per phone number and email, so "07…", "+447…" and " +44 7… " are the same person. */
export function normalisePhone(raw: string): string {
  const d = raw.replace(/[\s()-]/g, "").replace(/^whatsapp:/, "");
  if (d.startsWith("00")) return "+" + d.slice(2);
  return d.startsWith("07") ? "+44" + d.slice(1) : d;
}
export const normaliseEmail = (raw: string): string => raw.trim().toLowerCase();

export function addressFor(c: Customer, channel: SendChannel): string | undefined {
  if (channel === "email") return c.email ? normaliseEmail(c.email) : undefined;
  return c.phone ? normalisePhone(c.phone) : undefined;
}

export class SendGate {
  readonly #store: GateStore;
  readonly #policy: GatePolicy;
  readonly #transports: Partial<Record<SendChannel, Transport>>; // private: the only way to send
  readonly #tps: TpsCheck;
  readonly #clock: () => Date;
  readonly #paused: () => boolean;
  readonly #staffNumbers: string[];
  readonly #sendTimeoutMs: number;

  constructor(o: SendGateOptions) {
    this.#store = o.store;
    this.#policy = o.policy;
    this.#transports = { ...o.transports };
    this.#tps = o.tps ?? (async () => "unknown");
    this.#clock = o.clock ?? (() => new Date());
    this.#paused = o.paused ?? (() => false);
    this.#staffNumbers = (o.staffNumbers ?? []).map(normalisePhone);
    this.#sendTimeoutMs = o.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  }

  get policy(): GatePolicy {
    return structuredClone(this.#policy);
  }

  /** A dry run: what would happen to this proposal? Nothing is created or sent. */
  async check(req: OutboundRequest): Promise<GateDecision> {
    const d = await this.#evaluate(req);
    this.#store.audit({ kind: "check", actor: actorOf(req), contactId: req.contactId, channel: req.channel, data: { outcome: d.outcome, reasons: d.reasons.map((r) => r.code) } });
    return d;
  }

  /** The model's (or anyone's) way to ask for a message to go out. It may be blocked, queued for a person, or sent. */
  async propose(req: OutboundRequest): Promise<ProposeResult> {
    const prior = req.dedupeKey ? this.#store.approvalByKey(req.dedupeKey) : null;
    if (prior) return { status: "duplicate", approval: prior };
    const d = await this.#evaluate(req);
    const actor = actorOf(req);
    if (d.outcome === "block" || !d.address) {
      this.#store.audit({ kind: "blocked", actor, contactId: req.contactId, channel: req.channel, data: { reasons: d.reasons.map((r) => r.code), kind: d.kind } });
      return { status: "blocked", decision: d };
    }
    const sendNow = d.outcome === "allow";
    let approval: Approval;
    try {
      approval = this.#store.createApproval({
        status: sendNow ? "sending" : "pending",
        channel: req.channel, contactId: req.contactId, conversationId: req.conversationId,
        address: d.address, subject: req.subject, body: d.body,
        hash: payloadHash({ channel: req.channel, address: d.address, subject: req.subject, body: d.body }),
        kind: d.kind, actionClass: d.actionClass, author: req.author, dedupeKey: req.dedupeKey,
        // Sending now means either the author is a person or the business turned approval off for this class.
        decidedBy: sendNow ? (req.author.kind === "staff" ? req.author.id : `policy:approval-off:${d.actionClass}`) : undefined,
      });
    } catch (e) {
      // Another proposal with this key was created while this one was being checked: that one stands.
      const won = req.dedupeKey ? this.#store.approvalByKey(req.dedupeKey) : null;
      if (won) return { status: "duplicate", approval: won };
      throw e;
    }
    if (!sendNow) {
      this.#store.audit({ kind: "pending_approval", actor, contactId: req.contactId, channel: req.channel, approvalId: approval.id, data: { hash: approval.hash, actionClass: d.actionClass } });
      return { status: "pending_approval", decision: d, approval };
    }
    return this.#deliver(approval, actor);
  }

  /**
   * A person approves exactly what they saw. `seenHash` is the hash from the approval they were shown; if the
   * stored text has changed since, nothing is sent. Everything is checked again now: someone may have opted out meanwhile.
   */
  async approve(approvalId: string, by: Human, seenHash: string): Promise<SendOutcome> {
    if (by?.kind !== "staff" || !by.id) throw new GateError("humans_only", "Only a person can approve a message.");
    const a = this.#store.getApproval(approvalId);
    if (!a) throw new GateError("not_found", "There is no such approval.");
    if (a.status !== "pending") throw new GateError("not_pending", `This approval is ${a.status}, not waiting.`);
    const actual = payloadHash(a);
    if (actual !== a.hash || actual !== seenHash) {
      this.#store.audit({ kind: "approve_refused", actor: by.id, approvalId, data: { why: "hash mismatch" } });
      throw new GateError("hash_mismatch", "The message changed since it was shown to you, so it was not sent.");
    }
    // Re-checked as an automated call (the stricter reading), because OpenLine's own calls are AI-voiced.
    const d = await this.#evaluate({ channel: a.channel, contactId: a.contactId, conversationId: a.conversationId, kind: a.kind, subject: a.subject, body: a.body, author: a.author }, { skipApproval: true });
    if (d.outcome === "block" || d.address !== a.address || d.body !== a.body) {
      const why = d.address !== a.address ? [{ code: "address_changed", message: "The contact's address changed." }] : d.body !== a.body ? [{ code: "body_changed", message: "The message would now read differently." }] : d.reasons;
      this.#store.finishApproval(a.id, "blocked", { reasons: why });
      this.#store.audit({ kind: "blocked", actor: by.id, contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { reasons: why.map((r) => r.code), at: "approval" } });
      return { status: "blocked", decision: { ...d, outcome: "block", reasons: why } };
    }
    if (!this.#store.claimApproval(a.id, by.id)) throw new GateError("not_pending", "Someone else just decided this approval.");
    return this.#deliver({ ...a, status: "sending", decidedBy: by.id }, by.id);
  }

  /**
   * Logs a message the user's own assistant already sent through its own connector (for example Gmail). The gate cannot
   * stop that send, so this can't allow or block anything: it re-runs the rules on what was sent, writes the result to
   * the audit log, and counts the message toward the daily caps. A message that breaks the rules is recorded with the
   * reasons (`compliant: false`) so the owner can see it, and so the contact's follow-up state is not advanced silently.
   */
  async recordExternal(req: OutboundRequest & { checkedHash?: string; externalId?: string }): Promise<{ compliant: boolean; reasons: Reason[]; notes: string[]; hash: string; kind: MessageKind; address?: string }> {
    const d = await this.#evaluate(req, { skipApproval: true });
    const reasons = [...d.reasons];
    // Marketing text without the opt-out line is a breach even though the gate would only have appended it.
    if (d.outcome !== "block" && d.body !== req.body) reasons.push({ code: "body_differs", message: "The message sent is missing text the gate requires (for example the opt-out line)." });
    const hash = payloadHash({ channel: req.channel, address: d.address ?? "", subject: req.subject, body: req.body });
    const notes = [...d.notes];
    if (req.checkedHash && req.checkedHash !== hash) notes.push("The text sent is not the text that was checked.");
    const compliant = reasons.length === 0;
    const actor = actorOf(req);
    // A "release" row, like any send, so external messages count toward the per-contact, per-channel and daily caps.
    this.#store.audit({ kind: "release", actor, contactId: req.contactId, channel: req.channel, costGbp: 0, data: { hash, kind: d.kind, external: true } });
    this.#store.audit({ kind: "external_send", actor, contactId: req.contactId, channel: req.channel, data: { hash, compliant, reasons: reasons.map((r) => r.code), checked: req.checkedHash === hash, externalId: req.externalId } });
    return { compliant, reasons, notes, hash, kind: d.kind, address: d.address };
  }

  /**
   * Someone says no, with a reason. The reason is kept so the system can learn from it locally. A person or an
   * assistant acting for one may reject: stopping a message can't send anything. The log records which it was.
   */
  reject(approvalId: string, by: Human | Agent, reason: string): Approval {
    const ok = by?.kind === "staff" ? !!by.id : by?.kind === "agent" && !!by.id && !!by.onBehalfOf;
    if (!ok) throw new GateError("humans_only", "Only a person, or an assistant acting for a named person, can reject a message.");
    if (reason.trim().length < 3) throw new GateError("reason_needed", "Say why, in a few words. It's how the system learns.");
    const actor = deciderLabel(by);
    if (!this.#store.rejectApproval(approvalId, actor, reason.trim())) throw new GateError("not_pending", "That approval isn't waiting.");
    const a = this.#store.getApproval(approvalId)!;
    this.#store.audit({ kind: "rejected", actor, contactId: a.contactId, channel: a.channel, approvalId, data: { reason: reason.trim(), body: a.body, kind: a.kind } });
    return a;
  }

  /**
   * An assistant asks a person to approve a queued message (it can't approve it itself). The business's staff numbers
   * get the exact text and a short code; replying "YES <code>" approves it as that person (see channels/sms.ts).
   * Asked once per message, so a fooled assistant can't flood the owner's phone. A message too long to show in full in
   * a text gets no code: a person must read it whole, in the staff workspace, before it can be approved.
   */
  async requestApproval(approvalId: string, by: Agent): Promise<{ notified: boolean; code?: string; alreadyAsked: boolean }> {
    if (by?.kind !== "agent" || !by.id || !by.onBehalfOf) throw new GateError("agents_only", "Only an assistant acting for a named person asks for approval this way.");
    const a = this.#store.getApproval(approvalId);
    if (!a) throw new GateError("not_found", "There is no such approval.");
    if (a.status !== "pending") throw new GateError("not_pending", `This approval is ${a.status}, not waiting.`);
    if (this.#store.hasAudit("approval_requested", a.id)) return { notified: false, code: textApprovalCode(a), alreadyAsked: true };
    const contact = this.#store.contact(a.contactId);
    const shown = a.subject ? `Subject: ${a.subject}\n${a.body}` : a.body;
    const code = shown.length <= MAX_TEXT_APPROVAL_CHARS ? textApprovalCode(a) : undefined;
    const to = `${contact?.name ?? "a contact"} by ${a.channel === "sms" ? "text" : a.channel}`;
    const text = code
      ? `${this.#policy.disclosure.business}: your AI assistant asks you to approve this message to ${to}:\n\n${shown}\n\nReply YES ${code} to send it, or NO ${code} and a reason.`
      : `${this.#policy.disclosure.business}: your AI assistant asks you to approve a message to ${to}. It is too long to show here: read and approve it in the staff workspace.`;
    const notified = await this.notifyStaff(text);
    // `byText` marks that the full text and code went out: only then can a "YES <code>" reply approve it (textedForApproval).
    this.#store.audit({ kind: "approval_requested", actor: deciderLabel(by), contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { notified, byText: !!code } });
    return { notified, code, alreadyAsked: false };
  }

  /** Was this message texted in full to the business's staff for approval? Only then may a texted "YES <code>" approve it. */
  textedForApproval(approvalId: string): boolean {
    return this.#store.hasAudit("approval_requested", approvalId, { byText: true, notified: true });
  }

  /** Records an opt-out. Suppression is only ever added to, never removed. */
  optOut(o: { contactId?: string; address?: string; channel?: SendChannel | "all"; reason: string; source: string }): void {
    const values = new Set<string>();
    if (o.address) values.add(o.address.includes("@") ? normaliseEmail(o.address) : normalisePhone(o.address));
    const c = o.contactId ? this.#store.contact(o.contactId) : null;
    if (c?.phone) values.add(normalisePhone(c.phone));
    if (c?.email) values.add(normaliseEmail(c.email));
    for (const value of values) this.#store.suppress({ value, channel: o.channel ?? "all", reason: o.reason, source: o.source });
    this.#store.audit({ kind: "opt_out", actor: o.source, contactId: o.contactId, data: { channel: o.channel ?? "all", reason: o.reason, count: values.size } });
  }

  /**
   * The outbox sweep, run at start-up and every minute by the server. A row still "sending" long after any live send
   * would have settled (twice the send timeout) was left by a process that stopped mid-send. It becomes "failed",
   * uncertain, with a reason, and staff are told. It is never re-sent: at most once beats a double text.
   */
  async recoverStuckSends(): Promise<Approval[]> {
    const cutoff = new Date(this.#clock().getTime() - 2 * this.#sendTimeoutMs).toISOString();
    const stuck = this.#store.stuckSending(cutoff);
    for (const a of stuck) {
      this.#store.finishApproval(a.id, "failed", { error: UNCERTAIN_SEND, uncertain: true });
      this.#store.audit({ kind: "failed", actor: "system", contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { error: "interrupted", uncertain: true } });
    }
    if (stuck.length) await this.notifyStaff(`${this.#policy.disclosure.business}: ${stuck.length} message${stuck.length === 1 ? " was" : "s were"} interrupted while sending and may not have arrived. Nothing was re-sent. See Approvals (failed) in the staff workspace.`);
    return stuck;
  }

  /** A text to the business's own configured staff (a handover note). Not to customers, so not gated; still audited. */
  async notifyStaff(text: string): Promise<boolean> {
    const send = this.#transports.sms;
    // Not blocked by the kill switch: the owner must still be able to reach themselves (and confirm a PAUSE).
    if (!send || this.#staffNumbers.length === 0) return false;
    let ok = false;
    for (const to of this.#staffNumbers) {
      const r = await send({ to, body: text.slice(0, 1000) });
      ok = ok || r.ok;
    }
    this.#store.audit({ kind: "staff_notice", actor: "system", channel: "sms", data: { delivered: ok } });
    return ok;
  }

  // ------------------------------------------------------------------ inside

  /** The only function that calls a transport. Callers have just passed every check. */
  async #deliver(a: Approval, actor: string): Promise<SendOutcome> {
    const cost = this.#policy.costGbp[a.channel];
    // Written before sending, so two sends racing each other both count toward the caps.
    this.#store.audit({ kind: "release", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id, costGbp: cost, data: { hash: a.hash, decidedBy: a.decidedBy, kind: a.kind } });
    const transport = this.#transports[a.channel];
    if (!transport) {
      this.#store.finishApproval(a.id, "approved_manual", { note: "no transport for this channel" });
      this.#store.audit({ kind: "no_transport", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id });
      return { status: "approved_manual", approval: this.#store.getApproval(a.id)! };
    }
    let r: Awaited<ReturnType<Transport>> | { ok: false; error: string; uncertain: true };
    const call = transport({ to: a.address, body: a.body, subject: a.subject, conversationId: a.conversationId, kind: a.kind, automated: a.author.kind !== "staff" })
      .catch((err): Awaited<ReturnType<Transport>> => ({ ok: false, error: String(err) }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<{ ok: false; error: string; uncertain: true }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: UNCERTAIN_SEND, uncertain: true }), this.#sendTimeoutMs);
    });
    r = await Promise.race([call, timedOut]);
    clearTimeout(timer);
    if ("uncertain" in r) {
      // If the provider answers after all, the truth replaces "uncertain" (see finishApproval), still without re-sending.
      void call.then((late) => {
        this.#store.finishApproval(a.id, late.ok ? "sent" : "failed", late.ok ? { providerId: late.id, late: true } : { error: late.error, late: true });
        this.#store.audit({ kind: late.ok ? "sent" : "failed", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { late: true } });
      });
      this.#store.finishApproval(a.id, "failed", { error: r.error, uncertain: true });
      this.#store.audit({ kind: "failed", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { error: "timeout", uncertain: true } });
      return { status: "failed", approval: this.#store.getApproval(a.id)!, error: r.error };
    }
    if (r.ok) {
      this.#store.finishApproval(a.id, "sent", { providerId: r.id });
      this.#store.audit({ kind: "sent", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id });
      return { status: "sent", approval: this.#store.getApproval(a.id)! };
    }
    this.#store.finishApproval(a.id, "failed", { error: r.error });
    this.#store.audit({ kind: "failed", actor, contactId: a.contactId, channel: a.channel, approvalId: a.id, data: { error: r.error.slice(0, 300) } });
    return { status: "failed", approval: this.#store.getApproval(a.id)!, error: r.error };
  }

  async #evaluate(req: OutboundRequest, opts: { skipApproval?: boolean } = {}): Promise<GateDecision> {
    const p = this.#policy;
    const reasons: Reason[] = [];
    const notes: string[] = [];
    const no = (code: string, message: string) => void reasons.push({ code, message });
    const now = this.#clock();

    const contact = this.#store.contact(req.contactId);
    const blocked = (): GateDecision => ({ outcome: "block", reasons, notes, kind: "marketing", actionClass: req.channel === "call" ? "call" : "outreach", recipientType: "unknown", body: req.body });
    if (!contact) {
      no("unknown_contact", "There is no such contact.");
      return blocked();
    }

    if (this.#paused()) no("paused", "Sending is paused by the owner.");
    if (!p.channels[req.channel]?.enabled) no("channel_off", `${req.channel} is switched off for this business.`);
    if (!req.body.trim()) no("empty", "The message is empty.");

    const address = addressFor(contact, req.channel);
    if (!address) no("no_address", `This contact has no ${req.channel === "email" ? "email address" : "phone number"}.`);

    // The conversation must belong to this contact: a reply can't be steered to someone else's address.
    if (req.conversationId && this.#store.conversationContact(req.conversationId) !== contact.id) {
      no("conversation_mismatch", "That conversation belongs to a different contact.");
    }

    // Unknown counts as individual: the stricter rules apply until someone confirms a business.
    const recipientType: RecipientType = contact.recipientType ?? "unknown";
    const isCompany = recipientType === "company";

    // Service or marketing is decided here, from facts: did this person write to us lately? The proposer's label can
    // only make a message stricter, never looser.
    const inbound = this.#store.lastInboundAt(contact.id);
    const recent = inbound !== null && now.getTime() - new Date(inbound).getTime() <= p.serviceWindowDays * 86_400_000;
    const kind: MessageKind = req.kind === "service" && recent ? "service" : "marketing";
    if (req.kind === "service" && kind === "marketing") notes.push("Treated as marketing: this contact hasn't written to us in the last " + p.serviceWindowDays + " days.");

    const addresses = [contact.phone && normalisePhone(contact.phone), contact.email && normaliseEmail(contact.email)].filter((x): x is string => !!x);
    const sup = this.#store.isSuppressed(addresses, req.channel);
    if (sup) no("suppressed", `This contact opted out (${sup.reason}).`);

    let body = req.body;
    // Anything written by software says so: the first AI message to a person on a channel names the business's AI
    // assistant, and every AI email's sign-off does. Added here so the model forgetting (or being talked out of it) can't
    // skip it. Staff and system messages are never touched, so a person's words are never labelled AI.
    if (req.author.kind === "staff" && req.channel === "email") body = withStaffSignOff(body, req.author.name, p.disclosure.business);
    if ((req.author.kind === "ai" || req.author.kind === "mcp") && req.channel !== "call") {
      const { business, template } = p.disclosure;
      // An AI sentence claiming to be a person is replaced by the disclosure, and the catch is logged.
      const scrubbed = scrubHumanClaims(body, business, template);
      if (scrubbed.hit) {
        body = scrubbed.text;
        notes.push("A sentence claiming to be a person was replaced with the AI disclosure.");
        this.#store.audit({ kind: "claimed_human", actor: actorName(req.author), contactId: contact.id, channel: req.channel, data: { reason: "claimed to be human" } });
      }
      if (!this.#store.hasAiMessage(contact.id, req.channel)) body = withDisclosure(body, business, template);
      if (req.channel === "email") body = withEmailSignOff(body, business);
    }
    if (kind === "marketing") {
      if (!p.sender.name.trim() || (req.channel === "email" && !p.sender.address?.trim())) no("missing_sender", "Marketing messages must say who is sending and how to reach them. Set the sender in the business settings.");
      const line = p.optOut[req.channel];
      if (line && !body.toLowerCase().includes(line.toLowerCase())) {
        if (p.autoAppendOptOut) body = `${body.trimEnd()}\n\n${line}`;
        else no("missing_opt_out", "Marketing messages must include an opt-out line.");
      }
      const consents = this.#store.consents(contact.id).filter((c) => !c.revokedAt && (c.channel === req.channel || c.channel === "all") && c.source.trim());
      if (req.channel === "call") {
        const callConsent = consents.some((c) => c.basis === "consent");
        if ((req.automated ?? true) && !consents.some((c) => c.basis === "consent" && c.coversAutomatedCalls)) {
          no("automated_call_needs_consent", "Automated or AI-voiced marketing calls need consent that specifically covers them.");
        }
        if (address && !callConsent) {
          const tps = await this.#tps(address, recipientType);
          if (tps === "registered") no("tps_registered", "This number is on the TPS or CTPS.");
          else if (tps === "unknown") no("tps_unknown", "This number hasn't been checked against the TPS and CTPS.");
          if (consents.length === 0) no("no_basis", "There is no lawful-basis record for calling this contact.");
        }
      } else if (isCompany) {
        if (consents.length === 0) no("no_basis", "There is no consent or lawful-basis record for this contact.");
      } else {
        const softOk = req.channel === "email" || req.channel === "sms";
        const ok = consents.some((c) => c.basis === "consent" || (softOk && (c.basis === "soft_opt_in" || c.basis === "existing_customer")));
        if (!ok) no("no_consent", "This contact is an individual (or not yet known to be a business), so marketing needs a consent record for this channel.");
      }
    }

    // Caps are counted from the audit log, so nothing the proposer says can change them.
    // Marketing to one person is capped tightly; a back-and-forth service conversation gets far more room.
    const since = startOfDay(now);
    const perContact = kind === "marketing" ? p.caps.perContactPerDay : p.caps.servicePerContactPerDay;
    if (this.#store.releasedCount({ since, contactId: contact.id, kind }) >= perContact) no("cap_contact", "Daily limit for this contact reached.");
    if (this.#store.releasedCount({ since, channel: req.channel }) >= p.caps.perChannelPerDay) no("cap_channel", `Daily limit for ${req.channel} reached.`);
    if (this.#store.releasedCount({ since }) >= p.caps.perBusinessPerDay) no("cap_business", "Daily limit for the business reached.");
    if (this.#store.releasedSpend(since) + p.costGbp[req.channel] > p.caps.spendPerDayGbp) no("cap_spend", "Daily spend limit reached.");

    // The class comes from the effective kind, so a false "service" label can't switch approval off.
    const effClass: ActionClass = req.channel === "call" ? "call" : kind === "service" ? "reply" : "outreach";
    const needsApproval = !opts.skipApproval && (req.queueOnly === true || (req.author.kind !== "staff" && p.approval[effClass] !== "off"));
    return {
      outcome: reasons.length ? "block" : needsApproval ? "needs_approval" : "allow",
      reasons, notes, kind, actionClass: effClass, recipientType, address, body,
    };
  }
}

/** The longest message (subject and body) shown in full in an approval text. Longer ones are approved in the workspace. */
export const MAX_TEXT_APPROVAL_CHARS = 700;
/** The code a person texts back to approve a message: the start of its payload hash, so it names exactly that text. */
export const textApprovalCode = (a: Pick<Approval, "hash">): string => a.hash.slice(0, 6);
/** How a decider appears in `decidedBy` and the audit log: "staff:sam", or "mcp (for staff:sam)" for an assistant. */
export const deciderLabel = (by: Human | Agent): string => (by.kind === "staff" ? by.id : `${by.id} (for ${by.onBehalfOf})`);

const startOfDay = (d: Date): string => d.toISOString().slice(0, 10) + "T00:00:00.000Z";
const actorName = (a: Author): string => (a.kind === "staff" ? a.id : a.kind);
const actorOf = (r: OutboundRequest): string => (r.via ? `${actorName(r.author)}:${r.via}` : actorName(r.author));
