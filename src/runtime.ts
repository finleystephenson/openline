// The composition root: builds the store, the send gate, the core and the model from settings. The web server and the
// MCP server both start here, so they share one set of rules. Nothing else constructs a SendGate or a transport.

import type { Server } from "node:http";
import { anthropic } from "./adapters/anthropic.ts";
import { SqliteStore } from "./adapters/sqlite-store.ts";
import { callTransport, smsTransport } from "./channels/twilio-api.ts";
import { whatsappTransport } from "./channels/whatsapp.ts";
import { emailTransport, type SmtpSettings } from "./channels/email-smtp.ts";
import { relayTwiml } from "./channels/voice.ts";
import { frontDeskConnector } from "./connectors/front-desk.ts";
import { defaultPolicy, SendGate, type GatePolicy, type SendChannel, type Transport } from "./core/gate.ts";
import { defineBusiness, type BusinessProfile } from "./core/business.ts";
import { parseFacts } from "./agents/facts.ts";
import { parseHours } from "./agents/profile.ts";
import { OpenLine } from "./core/openline.ts";
import { InboxWorker } from "./core/inbox.ts";
import { handleTexts } from "./channels/sms.ts";
import { handleEmails } from "./channels/email.ts";
import type { Connector, ModelProvider } from "./core/ports.ts";
import { emailSettings, loadSettings, twilioSettings, whatsappSettings, type Settings } from "./settings.ts";

export type Runtime = ReturnType<typeof createRuntime>;

const noModel: ModelProvider = {
  name: "none",
  async step() {
    throw new Error("No model is configured (set ANTHROPIC_API_KEY).");
  },
};

export function createRuntime(settings: Settings = loadSettings(), opts: {
  model?: boolean;
  /** Replace the models (tests and --dry evals use a stub). */
  models?: { default: ModelProvider; voice?: ModelProvider };
  /** Run a different business than the front desk (the Overthought journey eval does). The send gate is unchanged. */
  connector?: Connector;
  profile?: BusinessProfile;
  /** Replace the SMTP client (tests use nodemailer's in-memory stream transport). */
  mailer?: { sendMail: NonNullable<Parameters<typeof emailTransport>[2]>["sendMail"] };
  /** Replace every transport (tests record what would have been sent instead of calling Twilio). */
  transports?: Partial<Record<SendChannel, Transport>>;
  /** Pause before an inbox run that threw is retried (tests make it short). */
  inboxRetryMs?: number;
} = {}) {
  const { env, business: b } = settings;
  const store = new SqliteStore(env.DATABASE_PATH);
  const twilio = twilioSettings(settings);

  const state = { paused: env.OPENLINE_PAUSE_SENDS === "1" };
  const policy: GatePolicy = defaultPolicy({
    sender: b.sender ?? { name: b.name },
    channels: b.gate.channels as GatePolicy["channels"] | undefined,
    approval: b.gate.approval as GatePolicy["approval"] | undefined,
    caps: b.gate.caps as GatePolicy["caps"] | undefined,
    serviceWindowDays: b.gate.serviceWindowDays,
    optOut: b.gate.optOut as GatePolicy["optOut"] | undefined,
    costGbp: b.gate.costGbp as GatePolicy["costGbp"] | undefined,
    autoAppendOptOut: b.gate.autoAppendOptOut,
    disclosure: { business: b.name, template: b.disclosure },
  });
  const transports: Partial<Record<SendChannel, ReturnType<typeof smsTransport>>> = twilio
    ? { sms: smsTransport(twilio), call: callTransport(twilio, relayTwiml(twilio.publicUrl, b.name, b.disclosure), b.limits.maxCallSeconds + 30) }
    : {};
  // WhatsApp needs its own credentials AND the business switching the channel on (the gate checks the second).
  const wa = whatsappSettings(settings);
  if (wa) transports.whatsapp = whatsappTransport(wa);
  // Email goes out over SMTP only when the whole SMTP block is set. Without it, approved emails stay "approved_manual" as before.
  const email = emailSettings(settings);
  if (email.smtp) transports.email = emailTransport({ ...(email.smtp satisfies SmtpSettings), publicUrl: env.PUBLIC_URL }, store, opts.mailer);
  const gate = new SendGate({
    store, policy, transports: opts.transports ?? transports,
    paused: () => state.paused,
    staffNumbers: env.HANDOVER_PHONE ? [env.HANDOVER_PHONE] : [],
    // No real TPS/CTPS lookup ships here: the default answer is "unknown", which blocks marketing calls until one is plugged in.
  });

  const profile: BusinessProfile = opts.profile ?? defineBusiness({
    name: b.name,
    disclosure: b.disclosure,
    knowledge: settings.facts,
    // Agent bookings and quotes are always a request: the person confirms, then staff decide (see channels/agent.ts).
    policy: { share_booking_link: "auto", save_enquiry: "auto", agent_booking: "customer", agent_quote: "customer", ...b.policy },
    limits: { dailySpendUsd: settings.dailySpendUsd, messagesPerConversation: b.limits.messagesPerConversation },
  });
  const models = opts.models ?? (opts.model === false || !env.ANTHROPIC_API_KEY
    ? { default: noModel }
    : { default: anthropic({ model: env.OPEN_LINE_MODEL, apiKey: env.ANTHROPIC_API_KEY }), voice: anthropic({ model: env.OPEN_LINE_VOICE_MODEL, fast: true, effort: "low", apiKey: env.ANTHROPIC_API_KEY }) });
  const openline = new OpenLine({ store, connector: opts.connector ?? frontDeskConnector({ store, bookingUrl: b.bookingUrl }), business: profile, models, timeZone: b.timeZone, hours: parseHours(parseFacts(settings.facts).find((f) => /hours|open/i.test(f.heading))?.text ?? "") });

  // Inbound texts and emails wait here before the AI sees them (core/inbox.ts). Only the server calls inbox.recover().
  const inbox = new InboxWorker({
    store,
    batchMs: { sms: env.OPENLINE_BATCH_MS },
    retryMs: opts.inboxRetryMs,
    handle: (channel, sender, events) => (channel === "sms" ? handleTexts(rt, sender, events) : handleEmails(rt, events)),
  });

  const rt = { settings, store, gate, email, openline, profile, twilio, state, inbox, hasModel: models.default !== noModel };
  return rt;
}

export type { Server };
