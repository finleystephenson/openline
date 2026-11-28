// The inbox: how inbound texts and emails reach the AI without being lost, answered twice or answered in pieces.
//
// The shape follows Anthropic's "Building always-on agents" (13 Nov 2026): an event inbox, one worker per inbox, and
// quick messages batched into one turn. Concretely:
//
//   1. Persist first. A channel writes the event here (SQLite) before it answers the provider, so a crash or restart
//      can't lose it. The provider's own id (Twilio's MessageSid, the email's Message-ID) is unique, so a provider
//      retrying the same webhook adds nothing.
//   2. One worker per sender. Events from one sender (one phone number, one email address: one conversation) are
//      handled one run at a time, in order. Different senders run side by side.
//   3. Batch. A run starts `batchMs` after the sender's last event (never later than `maxWaitMs` after the first), and
//      takes every event that sender has waiting, so "Hi" and "is the garage open Saturday?" sent a second apart get
//      one reply, not two.
//   4. Recover. On start-up, events a dead process left half-done go back in the queue. Handlers are written so a
//      re-run is safe: a message already on the timeline is not added again (`appended`), the AI only runs on what it
//      hasn't seen, and the reply's outbox key (see SendGate's dedupeKey) stops it being sent twice.
//   5. Retry, then stop. A run that throws (the model API is down) is retried after a pause, up to `maxAttempts`
//      times, then marked failed with the error, where a person can see it.
//
// One server process reads one database's inbox. The MCP connector runs in its own process and never starts a worker.

export type InboundChannel = "sms" | "email";
export type InboundStatus = "pending" | "processing" | "done" | "failed";

export type InboundEvent = {
  id: number;
  channel: InboundChannel;
  /** The provider's id for the message. Unique per channel: the de-duplication key. */
  providerId: string;
  /** Normalised phone number or email address. Events are grouped (one worker, one batch) by this. */
  sender: string;
  /** The message as the AI should read it (for email: subject, plain text and an attachments note). */
  text: string;
  /** Channel-specific details a handler needs later (for email: threading headers and the sender's name). */
  meta?: unknown;
  status: InboundStatus;
  attempts: number;
  /** The message is on the conversation's timeline already (a re-run must not add it again). */
  appended: boolean;
  /** What the handler did with it ("replied", "queued", "ignored:..."): for logs and tests. */
  result?: string;
  error?: string;
  receivedAt: string;
};
export type NewInboundEvent = Pick<InboundEvent, "channel" | "providerId" | "sender" | "text" | "meta">;

/** What the inbox needs from storage. Synchronous, like GateStore: a claim is one atomic step. */
export interface InboxStore {
  /** Saves an event before anything acts on it. Null if this provider id was seen before (a retry). */
  addInbound(e: NewInboundEvent): InboundEvent | null;
  hasInbound(channel: InboundChannel, providerId: string): boolean;
  getInbound(id: number): InboundEvent | null;
  /** Every pending event from one sender, oldest first, moved to "processing" in one transaction. */
  claimInbound(channel: InboundChannel, sender: string): InboundEvent[];
  markInboundAppended(ids: number[]): void;
  finishInbound(id: number, status: "done" | "pending" | "failed", o?: { result?: string; error?: string }): void;
  /** Start-up only: events left "processing" by a process that died go back to "pending". Returns how many. */
  requeueInterrupted(): number;
  pendingSenders(): { channel: InboundChannel; sender: string }[];
}

/**
 * Handles one run: events from one sender, oldest first. Returns a result per event (same order), or nothing.
 * Must be safe to run again on the same events (see point 4 above).
 */
export type InboxHandler = (channel: InboundChannel, sender: string, events: InboundEvent[]) => Promise<(string | undefined)[] | void>;

export type InboxOptions = {
  store: InboxStore;
  handle: InboxHandler;
  /** How long to wait after a sender's last event before answering. Per channel; email needs no wait. */
  batchMs?: Partial<Record<InboundChannel, number>>;
  /** The longest anyone waits for a batch to close, however often they keep writing. */
  maxWaitMs?: number;
  maxAttempts?: number;
  /** Pause before a retry, multiplied by the attempt number. */
  retryMs?: number;
  log?: (msg: string) => void;
};

type Slot = { timer?: ReturnType<typeof setTimeout>; firstAt: number; running: boolean; again: boolean };

export class InboxWorker {
  readonly #store: InboxStore;
  readonly #handle: InboxHandler;
  readonly #batchMs: Record<InboundChannel, number>;
  readonly #maxWaitMs: number;
  readonly #maxAttempts: number;
  readonly #retryMs: number;
  readonly #log: (msg: string) => void;
  readonly #slots = new Map<string, Slot>();
  /** Callers waiting for one event to finish (tests, and the IMAP loop, which marks mail read only after). */
  readonly #waiters = new Map<number, { resolve: (r: string | undefined) => void; reject: (e: Error) => void }[]>();
  #busy = 0;
  #idle: (() => void)[] = [];

  constructor(o: InboxOptions) {
    this.#store = o.store;
    this.#handle = o.handle;
    this.#batchMs = { sms: 3000, email: 0, ...o.batchMs };
    this.#maxWaitMs = o.maxWaitMs ?? 10_000;
    this.#maxAttempts = o.maxAttempts ?? 3;
    this.#retryMs = o.retryMs ?? 30_000;
    this.#log = o.log ?? ((m) => console.error(m));
  }

  /**
   * Saves an inbound event and schedules its sender's next run. `duplicate` means the provider sent it before; it
   * is not handled again. `done` settles when this event has been handled (or has finally failed).
   */
  receive(e: NewInboundEvent): { duplicate: boolean; id?: number; done: Promise<string | undefined> } {
    const saved = this.#store.addInbound(e);
    if (!saved) return { duplicate: true, done: Promise.resolve("duplicate") };
    const done = this.#waitFor(saved.id);
    this.#schedule(e.channel, e.sender);
    return { duplicate: false, id: saved.id, done };
  }

  /** Start-up: re-queue what a dead process left half-done, then schedule every sender with something waiting. */
  recover(): number {
    const n = this.#store.requeueInterrupted();
    for (const { channel, sender } of this.#store.pendingSenders()) this.#schedule(channel, sender, 0);
    return n;
  }

  /** Resolves when no run is scheduled or running. For tests and a clean shutdown. */
  idle(): Promise<void> {
    if (this.#busy === 0 && this.#slots.size === 0) return Promise.resolve();
    return new Promise((r) => this.#idle.push(r));
  }

  #waitFor(id: number): Promise<string | undefined> {
    return new Promise((resolve, reject) => {
      const list = this.#waiters.get(id) ?? [];
      list.push({ resolve, reject });
      this.#waiters.set(id, list);
    });
  }

  #settle(id: number, r: { result?: string } | { error: Error }) {
    for (const w of this.#waiters.get(id) ?? []) ("error" in r ? w.reject(r.error) : w.resolve(r.result));
    this.#waiters.delete(id);
  }

  #schedule(channel: InboundChannel, sender: string, delay?: number): void {
    const key = `${channel}\u0000${sender}`;
    const now = Date.now();
    let slot = this.#slots.get(key);
    if (!slot) this.#slots.set(key, (slot = { firstAt: now, running: false, again: false }));
    // A run is going for this sender: the new event waits for the next run, so this sender's runs never overlap.
    if (slot.running) { slot.again = true; return; }
    if (slot.timer) clearTimeout(slot.timer);
    const wait = delay ?? Math.max(0, Math.min(this.#batchMs[channel], slot.firstAt + this.#maxWaitMs - now));
    slot.timer = setTimeout(() => void this.#run(key, channel, sender), wait);
  }

  async #run(key: string, channel: InboundChannel, sender: string): Promise<void> {
    const slot = this.#slots.get(key)!;
    slot.timer = undefined;
    slot.running = true;
    this.#busy++;
    let retryIn: number | undefined;
    try {
      const events = this.#store.claimInbound(channel, sender);
      if (events.length) retryIn = await this.#handleClaimed(channel, sender, events);
    } finally {
      slot.running = false;
      this.#busy--;
      if (slot.again || retryIn !== undefined) {
        slot.again = false;
        slot.firstAt = Date.now();
        this.#schedule(channel, sender, retryIn);
      } else {
        this.#slots.delete(key);
      }
      if (this.#busy === 0 && this.#slots.size === 0) for (const r of this.#idle.splice(0)) r();
    }
  }

  /** Runs the handler on claimed events and records the outcome. Returns a delay if they should be retried. */
  async #handleClaimed(channel: InboundChannel, sender: string, events: InboundEvent[]): Promise<number | undefined> {
    try {
      const results = (await this.#handle(channel, sender, events)) ?? [];
      events.forEach((e, i) => {
        this.#store.finishInbound(e.id, "done", { result: results[i] });
        this.#settle(e.id, { result: results[i] });
      });
      return undefined;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      // Every claimed event has the same attempt count unless some came back from an earlier interrupted run.
      const attempts = Math.max(...events.map((e) => e.attempts));
      const giveUp = attempts >= this.#maxAttempts;
      this.#log(`[inbox] ${channel} run failed (attempt ${attempts} of ${this.#maxAttempts}${giveUp ? ", giving up" : ""}): ${error.message.slice(0, 200)}`);
      for (const e of events) {
        this.#store.finishInbound(e.id, giveUp ? "failed" : "pending", { error: error.message });
        if (giveUp) this.#settle(e.id, { error });
      }
      return giveUp ? undefined : this.#retryMs * attempts;
    }
  }
}
