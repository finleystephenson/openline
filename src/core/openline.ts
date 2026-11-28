// OpenLine's core: one loop, many triggers.
//
// The AI acts when something happens: a customer writes, a colleague leaves a note, someone approves an action,
// the business reports an event. Each trigger appends entries to the conversation's timeline, then (if the AI is
// leading) runs the AI on everything it hasn't seen yet. Human collaboration and proactive messages aren't separate
// features bolted on; they're just more triggers into the same loop.
//
// Triggers for one conversation run one at a time, in order (see #serial), so two messages arriving together can't
// interleave their actions or race on the timeline.

import { permissionFor, ruleFor, titleFor, type BusinessProfile } from "./business.ts";
import { asksForPerson, confirmsPerson, disclosureLine, isDisclosed, PERSON_CONFIRMATION, scrubHumanClaims, claimsHuman } from "./disclosure.ts";
import type { Connector, ModelInput, ModelProvider, Store, ToolCall } from "./ports.ts";
import { systemPrompt } from "./prompt.ts";
import { limitSentences, timeLine, type OpeningHours } from "./hours.ts";
import type { Actor, Channel, Conversation, Customer, Entry, EntryBody, ToolSpec } from "./types.ts";

export type Staff = { id: string; name: string; simulated?: boolean };

export type OpenLineOptions = {
  store: Store;
  connector: Connector;
  business: BusinessProfile;
  /** The model for web and text, and optionally a faster one for the phone, where every half-second shows. */
  models: { default: ModelProvider; voice?: ModelProvider };
  /** The most model calls in one turn. A reply plus a few actions is plenty; stops a confused model looping. */
  maxSteps?: number;
  /** The business's clock. A simulated business can run on its own time; real ones use the real time. */
  clock?: () => Date;
  /** For saying the time the way the business's customers would. */
  timeZone?: string;
  /** Opening hours, so the AI is told "open now" or "closed now, next opens ..." as a fact worked out in code. */
  hours?: OpeningHours;
};

export type TurnResult = { reply: string; endCall: boolean };

// OpenLine's own tools, offered on every channel so the tool list never changes mid-conversation.
const BUILT_IN: ToolSpec[] = [
  {
    name: "bring_in_person",
    description:
      "Ask a colleague to join this conversation. Use straight away when the customer asks for a person, and when the situation needs human judgement. Write the summary so a colleague can help without reading everything.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why a person is needed, in a few words." },
        summary: { type: "string", description: "What the customer wants and what has happened so far, in two or three sentences." },
      },
      required: ["reason", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "end_call",
    description: "Phone only: hang up after your goodbye has been spoken, when the caller has finished.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const MAX_RESULT_CHARS = 6000; // a tool result is for the model to read; huge lists are cut, with a note saying so

export class OpenLine {
  readonly store: Store;
  #o: Required<Omit<OpenLineOptions, "models" | "hours">> & { hours?: OpeningHours } & { models: OpenLineOptions["models"] };
  #queues = new Map<string, Promise<unknown>>();
  #listeners = new Set<(e: Entry) => void>();
  #tools: Promise<ToolSpec[]> | null = null;
  #asked = new Set<string>(); // conversation + position of the last thing the AI saw: one person-request per turn

  constructor(o: OpenLineOptions) {
    this.#o = { maxSteps: 6, clock: () => new Date(), timeZone: "Europe/London", ...o };
    this.store = o.store;
  }

  /** The opening hours the AI is told about, if any (the eval shows them to its judge). */
  get hours(): OpeningHours | undefined { return this.#o.hours; }

  /** Every new timeline entry, as it happens. The web chat and the staff workspace stream from this. */
  onEntry(fn: (e: Entry) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Finds the customer behind a web id, phone or email (creating them on first contact) and their open conversation. */
  async open(key: { webId?: string; phone?: string; email?: string }, init?: { name?: string; ref?: string }): Promise<{ customer: Customer; conversation: Conversation }> {
    const s = this.store;
    let customer = await s.customer(key);
    if (!customer) customer = await s.createCustomer({ ...key, ...init });
    else if (init?.ref && !customer.ref) customer = await s.updateCustomer(customer.id, init);
    const conversation = (await s.openConversation(customer.id)) ?? (await s.createConversation(customer.id));
    return { customer, conversation };
  }

  // ------------------------------------------------------------------ triggers

  /** A customer wrote or spoke. Returns what the AI said back (empty if a person is leading). */
  customerSays(conversationId: string, channel: Channel, text: string, onText?: (d: string) => void): Promise<TurnResult> {
    return this.#serial(conversationId, () => this.#customerTurn(conversationId, channel, [text], onText));
  }

  /**
   * Messages that arrived together (two texts a second apart) get one reply: all are added in order, then the AI
   * runs once. `appended` is called as soon as they are on the timeline, so the inbox can record that a re-run of
   * this batch must not add them again (see core/inbox.ts).
   */
  customerBatch(conversationId: string, channel: Channel, texts: string[], appended?: () => void): Promise<TurnResult> {
    return this.#serial(conversationId, () => this.#customerTurn(conversationId, channel, texts, undefined, appended));
  }

  /**
   * After a restart, for a turn that was interrupted: the customer's messages are on the timeline, but the AI may not
   * have answered. If it hasn't seen them, it runs now. If it has, its reply is returned again: it may not have been
   * sent before the restart, and the outbox key stops it being sent twice if it was.
   */
  catchUp(conversationId: string, channel: Channel): Promise<TurnResult> {
    return this.#serial(conversationId, async () => {
      const conv = await this.store.getConversation(conversationId);
      if (conv.lead !== "ai") return { reply: "", endCall: false };
      const entries = await this.store.entries(conversationId);
      const lastCustomer = entries.filter((e) => e.type === "message" && e.by.kind === "customer").at(-1);
      if (!lastCustomer) return { reply: "", endCall: false };
      if (lastCustomer.id > conv.aiSeen) return this.#think(conv, channel);
      const answer = entries.filter((e) => e.id > lastCustomer.id && e.type === "message" && e.by.kind === "ai").at(-1);
      return { reply: answer && answer.type === "message" ? answer.text : "", endCall: false };
    });
  }

  async #customerTurn(conversationId: string, channel: Channel, texts: string[], onText?: (d: string) => void, appended?: () => void): Promise<TurnResult> {
    const conv = await this.store.getConversation(conversationId);
    const last = (await this.store.entries(conversationId)).filter((e) => e.type === "message" && e.by.kind === "customer").at(-1);
    if (last && last.type === "message" && last.channel !== channel) {
      await this.#append(conversationId, { type: "event", kind: "channel", summary: `The customer moved from ${channelName(last.channel)} to ${channelName(channel)}.` });
    }
    for (const text of texts) await this.#append(conversationId, { type: "message", by: { kind: "customer" }, channel, text });
    appended?.();
    if (conv.lead !== "ai") return { reply: "", endCall: false };
    // Asking for a person is recognised here, in code: the colleague is asked and the customer is told, whatever the
    // model does with the message. (A person is already leading in the branch above, so no AI reply is sent then.)
    const ask = texts.find(asksForPerson);
    if (ask !== undefined) await this.#requestPerson(conv, "asked for a person", `The customer asked for a person: "${ask.slice(0, 200)}"`);
    // Text, phone and email have no Confirm button: a plain "yes" (or "no") to the one action waiting for the
    // customer is their answer. Anything less clear, or a "yes" sent with other messages, goes to the AI, which asks again.
    if (channel !== "web" && texts.length === 1) {
      const waiting = await this.#waiting(conversationId, "awaiting_customer");
      const answer = clearAnswer(texts[0]);
      if (waiting.length === 1 && answer !== null) {
        return this.#decideNow(conversationId, waiting[0].actionId, answer, { kind: "customer" }, undefined, onText);
      }
    }
    return this.#think(conv, channel, onText, ask !== undefined);
  }

  /**
   * The words spoken before the customer says anything (the phone greeting). Recorded as the AI's first message, so the
   * AI doesn't introduce itself a second time and the timeline shows what the caller actually heard.
   */
  greet(conversationId: string, channel: Channel, text: string): Promise<Entry> {
    return this.#serial(conversationId, () => this.#append(conversationId, { type: "message", by: { kind: "ai" }, channel, text }));
  }

  /** Private guidance from a colleague. The AI acts on it straight away if it's leading. */
  staffNote(conversationId: string, staff: Staff, text: string): Promise<TurnResult> {
    return this.#serial(conversationId, async () => {
      const conv = await this.store.getConversation(conversationId);
      await this.#append(conversationId, { type: "note", by: staffActor(staff), text });
      return conv.lead === "ai" ? this.#think(conv, await this.#lastChannel(conversationId)) : { reply: "", endCall: false };
    });
  }

  /** A colleague writes to the customer directly. The AI sees it next time it runs, so it never repeats them. */
  staffSays(conversationId: string, staff: Staff, text: string): Promise<Entry> {
    return this.#serial(conversationId, async () =>
      this.#append(conversationId, { type: "message", by: staffActor(staff), channel: await this.#lastChannel(conversationId), text }),
    );
  }

  /** A colleague takes the lead. The AI stops replying until they hand back. */
  takeOver(conversationId: string, staff: Staff, reason = "joined the conversation"): Promise<void> {
    return this.#serial(conversationId, async () => {
      await this.store.updateConversation(conversationId, { lead: "staff", leadStaff: staff, attention: undefined });
      await this.#append(conversationId, { type: "lead", to: "staff", by: staffActor(staff), reason });
    });
  }

  /** The colleague hands the conversation back to the AI, optionally with a note on what to do next. */
  handBack(conversationId: string, staff: Staff, note?: string): Promise<TurnResult> {
    return this.#serial(conversationId, async () => {
      const conv = await this.store.updateConversation(conversationId, { lead: "ai", leadStaff: undefined });
      await this.#append(conversationId, { type: "lead", to: "ai", by: staffActor(staff), reason: "handed back" });
      if (note) await this.#append(conversationId, { type: "note", by: staffActor(staff), text: note });
      // Only reply if something is waiting for an answer; a hand-back after a finished conversation stays quiet.
      return note ? this.#think(conv, await this.#lastChannel(conversationId)) : { reply: "", endCall: false };
    });
  }

  /**
   * The customer confirms (or declines) an action, or a colleague approves (or rejects) one.
   * Approved actions run with the authority of whoever said yes: the customer's own account, or the colleague's role.
   */
  decide(conversationId: string, actionId: string, approved: boolean, by: Actor, reason?: string): Promise<TurnResult> {
    return this.#serial(conversationId, () => this.#decideNow(conversationId, actionId, approved, by, reason));
  }

  async #decideNow(conversationId: string, actionId: string, approved: boolean, by: Actor, reason?: string, onText?: (d: string) => void): Promise<TurnResult> {
    const entries = await this.store.entries(conversationId);
    const action = entries.find((e) => e.type === "action" && e.actionId === actionId);
    if (!action || action.type !== "action") throw new OpenLineError("not_found", "There's no such action in this conversation.");
    if (entries.some((e) => e.type === "decision" && e.actionId === actionId)) throw new OpenLineError("already_decided", "This action has already been decided.");
    const needs = action.status === "awaiting_customer" ? "customer" : action.status === "awaiting_staff" ? "staff" : null;
    if (!needs) throw new OpenLineError("not_waiting", "This action isn't waiting for a decision.");
    if (by.kind !== needs) throw new OpenLineError("forbidden", `Only the ${needs === "customer" ? "customer" : "staff"} can decide this action.`);

    await this.#append(conversationId, { type: "decision", actionId, approved, by, reason });
    if (approved) {
      const conv = await this.store.getConversation(conversationId);
      await this.#run(conv, actionId, action.tool, action.input, by.kind === "staff" ? { as: "staff", staffId: by.id } : { as: "customer" });
    }
    if (needs === "staff") await this.store.updateConversation(conversationId, { attention: undefined });
    const conv = await this.store.getConversation(conversationId);
    return conv.lead === "ai" ? this.#think(conv, await this.#lastChannel(conversationId), onText) : { reply: "", endCall: false };
  }

  /**
   * Something happened in the business that this customer should hear about: the start of proactive service.
   * `channel` says where to reach them (a delay goes by text even if they last wrote by email).
   */
  businessEvent(conversationId: string, kind: string, summary: string, opts: { data?: unknown; channel?: Channel } = {}): Promise<TurnResult> {
    return this.#serial(conversationId, async () => {
      const conv = await this.store.getConversation(conversationId);
      await this.#append(conversationId, { type: "event", kind, summary, data: opts.data });
      return conv.lead === "ai" ? this.#think(conv, opts.channel ?? (await this.#lastChannel(conversationId))) : { reply: "", endCall: false };
    });
  }

  async #waiting(conversationId: string, status: "awaiting_customer" | "awaiting_staff") {
    const es = await this.store.entries(conversationId);
    const decided = new Set(es.flatMap((e) => (e.type === "decision" ? [e.actionId] : [])));
    return es.filter((e): e is Extract<Entry, { type: "action" }> => e.type === "action" && e.status === status && !decided.has(e.actionId));
  }

  // ------------------------------------------------------------------ the loop

  async #think(conv: Conversation, channel: Channel, onText?: (d: string) => void, personAsked = false): Promise<TurnResult> {
    const { store, business, maxSteps } = this.#o;
    const intro = disclosureLine(business.name, business.disclosure);
    const model = (channel === "voice" && this.#o.models.voice) || this.#o.models.default;

    const entries = await store.entries(conv.id);
    const firstTurn = !entries.some((e) => e.type === "message" && e.by.kind === "ai");

    if ((await store.spendToday()) >= business.limits.dailySpendUsd) {
      const line = `${firstTurn ? intro + " " : ""}Sorry, the assistant has reached its limit for today. Please try again tomorrow.`;
      await this.#append(conv.id, { type: "message", by: { kind: "ai" }, channel, text: line });
      onText?.(line);
      return { reply: line, endCall: false };
    }

    const unseen = entries.filter((e) => e.id > conv.aiSeen);
    // The time goes in the conversation, not the instructions, so the instructions stay identical (and cached).
    let text = timeLine(this.#o.clock(), this.#o.timeZone, this.#o.hours) + "\n" + renderForModel(unseen, firstTurn);
    if (firstTurn) {
      const c = await store.getCustomer(conv.customerId);
      if (c.ref) text += `\n[OpenLine] The customer is signed in${c.name ? ` as ${c.name}` : ""} (account ${c.ref}), so they don't need verifying.`;
    }
    // On the phone, every word is spoken and the caller waits for it; a reminder on each turn keeps replies short.
    if (channel === "voice") text += "\n[OpenLine] You're on a phone call: reply in at most two short spoken sentences.";
    let input: ModelInput[] = [{ kind: "text", text }];
    let transcript = await store.transcript(conv.id);
    const tools = await this.#toolList();
    const said: string[] = [];
    let endCall = false;

    // Everything streamed to the customer (web, voice) passes one sentence at a time through two checks first: a
    // sentence claiming to be a person is swapped for the disclosure, and the first reply must say it's the business's
    // AI assistant, so it is held until the introduction is seen (at most two sentences) and prefixed if it isn't there.
    // Cost: a sentence is released when the next word starts, so the delay is about one word.
    // Spoken replies: the prompt asks for two sentences at most, this makes it so. The first reply gets one more for the introduction.
    const VOICE_SENTENCES = firstTurn ? 3 : 2;
    let spokenCount = 0;
    let buf = "", out = "", pend = "", pendN = 0, gating = firstTurn, claimed = false;
    const openGate = () => {
      gating = false;
      const piece = (isDisclosed(pend, business.name, business.disclosure) ? "" : intro + " ") + pend;
      pend = "";
      out += piece;
      onText?.(piece);
    };
    const accept = (sentence: string, gap: string) => {
      if (channel === "voice" && ++spokenCount > VOICE_SENTENCES) return;
      let t = sentence;
      if (claimsHuman(t)) {
        claimed = true;
        if (isDisclosed(out + pend, business.name, business.disclosure)) return;
        // Not introduced yet: the line goes at the front of the held text, where the introduction belongs.
        if (gating) { pend = `${intro} ${pend}`; openGate(); return; }
        t = intro;
      }
      const piece = t + gap;
      if (gating) {
        pend += piece;
        if (isDisclosed(pend, business.name, business.disclosure) || ++pendN >= 2) openGate();
      } else { out += piece; onText?.(piece); }
    };
    const emit = (d: string) => {
      buf += d;
      for (let m = /^([\s\S]*?[.!?])(\s+)/.exec(buf); m; m = /^([\s\S]*?[.!?])(\s+)/.exec(buf)) { accept(m[1], m[2]); buf = buf.slice(m[0].length); }
    };
    const endText = () => { if (buf) { accept(buf, ""); buf = ""; } if (gating && pend) openGate(); };

    for (let step = 0; step < maxSteps; step++) {
      let streamed = "";
      const res = await model.step({
        transcript, input, system: systemPrompt(business), tools, channel,
        onText: (d) => { if (!streamed && said.length) emit(" "); streamed += d; emit(d); },
      });
      transcript = res.transcript;
      await store.addSpend(res.costUsd);

      if (res.stop === "refused") {
        const line = "Sorry, I can't help with that here. I can bring in a colleague if you'd like.";
        said.push(line);
        if (!streamed) emit(line);
        endText();
        break;
      }
      if (res.text.trim()) { said.push(res.text.trim()); endText(); }
      if (res.stop !== "tools" || res.calls.length === 0) break;

      // All results go back together: providers expect one reply covering every call the model made at once.
      const results = [];
      for (const call of res.calls) {
        if (call.name === "end_call") { endCall = true; results.push({ callId: call.callId, content: "The call will end after your goodbye." }); continue; }
        results.push({ callId: call.callId, ...(await this.#handleCall(conv, call, channel)) });
      }
      input = [{ kind: "tool_results", results }];
      if (step === maxSteps - 1) said.push("Sorry, that took longer than it should. Could you say that again?");
    }

    endText();
    if (channel === "voice") { const t = limitSentences(said.join(" "), VOICE_SENTENCES); said.length = 0; said.push(t); }
    // A customer who asked for a person is always told, in code, that a colleague was asked.
    if (personAsked && !confirmsPerson(said.join(" "))) { said.push(PERSON_CONFIRMATION); onText?.(" " + PERSON_CONFIRMATION); }
    await store.saveTranscript(conv.id, transcript);
    let reply = said.join(" ").trim();
    // The AI never says it's a person. The stream was already checked sentence by sentence; this fixes the stored and
    // returned text the same way and puts the catch on the timeline. The send gate checks again before text or email.
    const scrubbed = scrubHumanClaims(reply, business.name, business.disclosure, firstTurn);
    if (scrubbed.hit) reply = scrubbed.text;
    if (scrubbed.hit || claimed) {
      await this.#append(conv.id, { type: "event", kind: "claimed_human", summary: "The AI's reply claimed to be a person (claimed to be human). The sentence was replaced with the AI disclosure." });
    }
    if (firstTurn && reply && !isDisclosed(reply, business.name, business.disclosure)) reply = `${intro} ${reply}`;
    if (reply) await this.#append(conv.id, { type: "message", by: { kind: "ai" }, channel, text: reply });
    // Everything up to here has now been seen by the AI, including its own actions and their results.
    const lastId = (await store.entries(conv.id)).at(-1)?.id ?? conv.aiSeen;
    await store.updateConversation(conv.id, { aiSeen: lastId });
    return { reply, endCall };
  }

  /** Asks a colleague to join. Once per turn: the code's own detection and the model's tool call don't double up. */
  async #requestPerson(conv: Conversation, reason: string, summary: string): Promise<void> {
    const key = `${conv.id}:${conv.aiSeen}`;
    if (this.#asked.has(key)) return;
    this.#asked.add(key);
    await this.store.updateConversation(conv.id, { attention: reason });
    await this.#append(conv.id, { type: "event", kind: "person_requested", summary: `A colleague was asked: ${reason}`, data: { reason, summary } });
  }

  /** One tool call from the model: a built-in, or a business action checked against the business's policy. */
  async #handleCall(conv: Conversation, call: ToolCall, channel: Channel): Promise<{ content: string; isError?: boolean }> {
    const { business } = this.#o;
    if (call.name === "bring_in_person") {
      const { reason = "", summary = "" } = (call.input ?? {}) as { reason?: string; summary?: string };
      await this.#requestPerson(conv, reason || "asked for a person", summary);
      return { content: "A colleague has been asked to join. Tell the customer honestly that you've asked a colleague, without promising when they'll reply. Keep helping in the meantime if you can." };
    }

    const permission = permissionFor(business, call.name, call.input);
    if (permission === "never") {
      return { content: `You're not allowed to use ${call.name}. If the customer needs it, use bring_in_person.`, isError: true };
    }
    const actionId = `A${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const title = titleFor(business, call.name, call.input);

    // A new version of an action still waiting for a yes replaces the old one, so there's only ever one live
    // Confirm button for it (the customer changed their mind about delivery; the AI re-did the basket).
    if (permission === "customer" || permission === "staff") {
      const es = await this.store.entries(conv.id);
      const decided = new Set(es.flatMap((e) => (e.type === "decision" ? [e.actionId] : [])));
      for (const old of es) {
        if (old.type === "action" && old.tool === call.name && old.status !== "running" && !decided.has(old.actionId)) {
          await this.#append(conv.id, { type: "decision", actionId: old.actionId, approved: false, by: { kind: "openline" }, reason: "replaced by a newer version" });
        }
      }
    }

    if (permission === "customer") {
      await this.#append(conv.id, { type: "action", actionId, tool: call.name, title, input: call.input, by: { kind: "ai" }, status: "awaiting_customer" });
      const how = channel === "web" ? "They can see a Confirm button with the details." : channel === "voice" ? "On the phone there's no button: ask them to say yes to confirm." : "There's no button here: ask them to reply YES to confirm.";
      return { content: `Waiting for the customer to confirm "${title}". ${how} Tell them exactly what they're confirming; don't say it's done.` };
    }
    if (permission === "staff") {
      await this.store.updateConversation(conv.id, { attention: `Approval needed: ${title}` });
      await this.#append(conv.id, { type: "action", actionId, tool: call.name, title, input: call.input, by: { kind: "ai" }, status: "awaiting_staff" });
      return { content: `"${title}" needs a colleague's approval. Tell the customer a colleague is checking it. You'll be told the outcome.` };
    }
    await this.#append(conv.id, { type: "action", actionId, tool: call.name, title, input: call.input, by: { kind: "ai" }, status: "running" });
    return this.#run(conv, actionId, call.name, call.input, { as: "ai" });
  }

  /** Runs an action in the business's systems and records what happened. */
  async #run(conv: Conversation, actionId: string, tool: string, input: unknown, who: { as: "ai" | "customer" | "staff"; staffId?: string }): Promise<{ content: string; isError?: boolean }> {
    const customer = await this.store.getCustomer(conv.customerId);
    let r;
    try {
      r = await this.#o.connector.call(tool, input, { as: who.as, staffId: who.staffId, conversationId: conv.id, customerRef: customer.ref });
    } catch (err) {
      r = { ok: false as const, error: { code: "connector_error", message: `The ${this.#o.connector.name} system didn't respond: ${String(err)}` } };
    }
    if (r.ok) {
      if (r.customerRef && r.customerRef !== customer.ref) await this.store.updateCustomer(customer.id, { ref: r.customerRef });
      await this.#append(conv.id, { type: "result", actionId, ok: true, summary: "Done", data: r.data });
      return { content: clip(JSON.stringify(r.data)) };
    }
    await this.#append(conv.id, { type: "result", actionId, ok: false, summary: r.error.message, data: r.error });
    return { content: `Failed (${r.error.code}): ${r.error.message}`, isError: true };
  }

  // ------------------------------------------------------------------ plumbing

  #toolList(): Promise<ToolSpec[]> {
    // The list is fixed once per process: business tools the policy allows at all, plus OpenLine's own.
    // Sorted, so the same deployment always sends the same list (stable for caching).
    // Each description gains a line saying what OpenLine allows, because the business system's own text describes its
    // roles, not this deployment (Overthought's checkout says "not available to the assistant"; here it is, with a yes).
    const b = this.#o.business;
    this.#tools ??= this.#o.connector.tools().then((all) =>
      [
        ...all
          .filter((t) => permissionFor(b, t.name, undefined) !== "never" || hasFunctionRule(b, t.name))
          .map((t) => ({ ...t, description: `${t.description}\n\nIn OpenLine: ${permissionNote(b, t.name)}` })),
        ...BUILT_IN,
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
    return this.#tools;
  }

  async #append(conversationId: string, body: EntryBody): Promise<Entry> {
    const e = await this.store.append(conversationId, body);
    for (const fn of this.#listeners) {
      try { fn(e); } catch (err) { console.error("[openline] listener failed", err); }
    }
    return e;
  }

  async #lastChannel(conversationId: string): Promise<Channel> {
    // The channel of the last message to or from the customer (the business may have written first, by text).
    const m = (await this.store.entries(conversationId)).filter((e) => e.type === "message" && e.by.kind !== "staff").at(-1);
    return m && m.type === "message" ? m.channel : "web";
  }

  #serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.#queues.set(key, settled);
    settled.then(() => { if (this.#queues.get(key) === settled) this.#queues.delete(key); });
    return next;
  }
}

export class OpenLineError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ------------------------------------------------------------------ how the timeline reads to the model

/**
 * Turns the entries the AI hasn't seen into one labelled message. Labels say who each line came from; customer text
 * has any leading "[" neutralised so a customer can't forge a staff or system label.
 */
export function renderForModel(entries: Entry[], firstTurn: boolean): string {
  const lines: string[] = [];
  for (const e of entries) {
    switch (e.type) {
      case "message":
        if (e.by.kind === "customer") lines.push(`[Customer · ${e.channel}] ${neutralise(e.text)}`);
        else if (e.by.kind === "staff") lines.push(`[${e.by.name} (staff) to the customer] ${e.text}`);
        break;
      case "note":
        if (e.by.kind === "staff") lines.push(`[Staff note from ${e.by.name}] ${e.text}`);
        break;
      case "decision":
        lines.push(`[OpenLine] ${e.by.kind === "customer" ? "The customer" : who(e.by)} ${e.approved ? "approved" : "declined"} action ${e.actionId}${e.reason ? ` (${e.reason})` : ""}.`);
        break;
      case "result":
        lines.push(`[OpenLine] Action ${e.actionId} ${e.ok ? "succeeded" : "failed"}: ${clip(JSON.stringify(e.ok ? e.data : e.summary), 3000)}`);
        break;
      case "lead":
        lines.push(e.to === "staff" ? `[OpenLine] ${who(e.by)} has joined and is leading the conversation.` : `[OpenLine] ${who(e.by)} handed the conversation back to you.`);
        break;
      case "event":
        if (e.kind !== "person_requested") lines.push(`[OpenLine] ${e.summary}`);
        break;
    }
  }
  if (firstTurn) lines.push("[OpenLine] This is your first reply in this conversation: say briefly that you're the AI assistant (the system adds this line if you forget).");
  return lines.join("\n") || "[OpenLine] Continue.";
}

/** A short, unmistakable yes or no; anything else (including a question) is left to the AI. */
export function clearAnswer(text: string): boolean | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (t.length > 40 || t.includes("?")) return null;
  if (/^(yes|yeah|yep|yup|y|confirm|confirmed|go ahead|do it|ok|okay|sure|please do|that's fine|that's great)\b/.test(t) && !/\b(not|don't|but|wait)\b/.test(t)) return true;
  if (/^(no|nope|n|cancel|don't|stop|not now)\b/.test(t)) return false;
  return null;
}

const neutralise = (t: string) => t.replace(/^\s*\[/gm, "(");
const who = (a: Actor) => (a.kind === "staff" ? `${a.name}${a.simulated ? " (a simulated colleague)" : ""}` : a.kind === "customer" ? "The customer" : "OpenLine");
const staffActor = (s: Staff): Actor => ({ kind: "staff", id: s.id, name: s.name, simulated: s.simulated });
const channelName = (c: Channel) => ({ web: "web chat", sms: "text", voice: "the phone", email: "email" })[c];
const clip = (s: string, n = MAX_RESULT_CHARS) => (s.length > n ? s.slice(0, n) + ` …(cut; ${s.length - n} more characters)` : s);
function permissionNote(b: BusinessProfile, tool: string): string {
  if (hasFunctionRule(b, tool)) return "you can request this; depending on the details it runs straight away or a colleague approves it first.";
  return {
    auto: "you can use this yourself.",
    customer: "you can request this for the customer; it runs in their name once they tap Confirm.",
    staff: "you can request this; a colleague approves it before it runs.",
    never: "not available.",
  }[permissionFor(b, tool, undefined)];
}
const hasFunctionRule = (b: BusinessProfile, tool: string) => typeof ruleFor(b, tool) === "function";
