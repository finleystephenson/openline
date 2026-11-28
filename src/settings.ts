// Settings for the running app, from two places, both checked at start-up (a front desk that half-works in front of a
// customer is worse than one that won't start):
//   1. the environment (.env): secrets and machine-specific values, never committed
//   2. the business folder (BUSINESS_DIR): who the front desk answers for. business.json (settings) and facts.md (what
//      the AI may say). If those files don't exist, business.example.json and facts.example.md are used, so a fresh
//      clone runs with made-up details and no real person's data.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { validDisclosure } from "./core/disclosure.ts";

const Env = z.object({
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  OPEN_LINE_MODEL: z.string().default("claude-sonnet-5-5"),
  // The phone has its own model because speed matters most there (see docs/how-it-works.md).
  OPEN_LINE_VOICE_MODEL: z.string().default("claude-haiku-5-5"),
  BUSINESS_DIR: z.string().default("src/example"),
  PORT: z.coerce.number().int().default(8787),
  PUBLIC_URL: z.string().url().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_NUMBER: z.string().optional(),
  /** The owner's mobile: gets handover texts, and its replies go to the customer. Personal, so it lives in .env only. */
  HANDOVER_PHONE: z.string().optional(),
  /** WhatsApp Cloud API. Off unless both are set and the business enables the whatsapp channel. See docs/whatsapp.md. */
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  /** Email in: an IMAP mailbox the business owns. TLS is always on (port 993). Use an app password, never the main one. See docs/email.md. */
  IMAP_HOST: z.string().optional(),
  IMAP_PORT: z.coerce.number().int().default(993),
  IMAP_USER: z.string().optional(),
  IMAP_PASSWORD: z.string().optional(),
  /** Email out: SMTP with TLS required (465 direct TLS, or 587 with STARTTLS that must succeed). */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  /** The From address. Defaults to SMTP_USER. */
  EMAIL_FROM: z.string().optional(),
  /** "0" answers mail whose sender your provider did not verify (SPF/DKIM/DMARC). Default is to ignore it. */
  EMAIL_REQUIRE_AUTH: z.string().optional(),
  /** Your provider's Authentication-Results host name. When set, only a header it wrote is believed. */
  EMAIL_AUTHSERV_ID: z.string().optional(),
  DATABASE_PATH: z.string().default("data/openline.db"),
  /** "1" stops every outbound message (the kill switch). The owner can also text PAUSE to the line. */
  OPENLINE_PAUSE_SENDS: z.string().optional(),
  /** Which MCP tools the connector offers: read,propose,manage,send. Default is the safe pair. */
  OPENLINE_MCP_SCOPES: z.string().default("read,propose"),
  /** Free Companies House API key (docs/prospecting.md). Only the prospecting signal tools use it; they fail clearly without it. */
  COMPANIES_HOUSE_API_KEY: z.string().optional(),
  /** The person the MCP assistant acts for. Its actions are logged as "mcp (for staff:<this>)"; it can never approve. */
  OPENLINE_OPERATOR: z.string().default("operator"),
  /** Milliseconds to wait after a text before answering, so quick texts in a row get one reply. Default 3000. */
  OPENLINE_BATCH_MS: z.coerce.number().int().min(0).max(30_000).default(3000),
  /** Known customer AI assistants: "Name=secret,Other=secret". A request using a listed name must carry its secret. */
  OPENLINE_AGENT_KEYS: z.string().optional(),
  /** "0" skips the made-up demo conversations the example business starts with (see src/staff/seed.ts). */
  OPENLINE_DEMO: z.string().optional(),
});

const Permission = z.enum(["auto", "customer", "staff", "never"]);
const Business = z.object({
  name: z.string().min(1),
  ownerName: z.string().default("the team"),
  bookingUrl: z.string().url().optional(),
  website: z.string().url().optional(),
  /** Public details for the machine-readable profile (schema.org). Only what the owner wants published. */
  profile: z.object({ type: z.string().regex(/^[A-Za-z]+$/).default("LocalBusiness"), telephone: z.string().max(40).optional(), email: z.string().max(200).optional() }).optional(),
  timeZone: z.string().default("Europe/London"),
  /** How the AI says it's an AI on its first message. Reword it if you like; it must still say "AI". There is no off switch. */
  disclosure: z.string().refine(validDisclosure, 'The disclosure line must say it is an AI (for example "Hi, I\'m {business}\'s AI assistant.").').optional(),
  /** Who marketing messages say they are from. Required by the send gate for marketing. */
  sender: z.object({ name: z.string(), address: z.string().optional() }).optional(),
  limits: z.object({
    messagesPerConversation: z.number().int().positive().default(20),
    maxCallSeconds: z.number().int().positive().default(180),
    dailySpendUsd: z.number().positive().optional(),
    dailySpendGbp: z.number().positive().optional(), // older files used pounds
  }).default({ messagesPerConversation: 20, maxCallSeconds: 180 }),
  /** Who may do what, by tool name. Anything not listed is "never". */
  policy: z.record(z.string(), Permission).default({}),
  /** Overrides for the send gate: which channels are on, where approval is off, caps. */
  gate: z.object({
    channels: z.record(z.string(), z.object({ enabled: z.boolean() })).optional(),
    approval: z.record(z.string(), z.enum(["required", "off"])).optional(),
    caps: z.record(z.string(), z.number()).optional(),
    serviceWindowDays: z.number().positive().optional(),
    optOut: z.record(z.string(), z.string()).optional(),
    costGbp: z.record(z.string(), z.number()).optional(),
    autoAppendOptOut: z.boolean().optional(),
  }).default({}),
});
export type BusinessFile = z.infer<typeof Business>;
export type Settings = { env: z.infer<typeof Env>; business: BusinessFile; facts: string; dailySpendUsd: number };

const USD_PER_GBP = 1 / 0.75; // an assumption, fine for a spending cap

function pick(dir: string, real: string, example: string): string {
  return existsSync(join(dir, real)) ? join(dir, real) : join(dir, example);
}

export function loadSettings(source: Record<string, string | undefined> = process.env): Settings {
  // A blank line in .env (KEY=) means "not set", not "set to nothing".
  const env = Env.parse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== "" && v !== undefined)));
  const dir = env.BUSINESS_DIR;
  const business = Business.parse(JSON.parse(readFileSync(pick(dir, "business.json", "business.example.json"), "utf8")));
  const facts = readFileSync(pick(dir, "facts.md", "facts.example.md"), "utf8");
  const dailySpendUsd = business.limits.dailySpendUsd ?? (business.limits.dailySpendGbp ?? 3) * USD_PER_GBP;
  return { env, business, facts, dailySpendUsd };
}

export function twilioSettings(s: Settings) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_NUMBER: number, PUBLIC_URL: publicUrl } = s.env;
  return sid && token && number && publicUrl ? { sid, token, number, publicUrl } : null;
}

export function whatsappSettings(s: Settings) {
  const { WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, WHATSAPP_ACCESS_TOKEN: accessToken } = s.env;
  return phoneNumberId && accessToken ? { phoneNumberId, accessToken } : null;
}

/** Email is on only when the whole path is configured: reading (IMAP) is optional, sending (SMTP) is what the gate needs. */
export function emailSettings(s: Settings) {
  const e = s.env;
  const from = (e.EMAIL_FROM ?? e.SMTP_USER)?.trim();
  const smtp = e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASSWORD && from ? { host: e.SMTP_HOST, port: e.SMTP_PORT, user: e.SMTP_USER, password: e.SMTP_PASSWORD, from } : null;
  const imap = e.IMAP_HOST && e.IMAP_USER && e.IMAP_PASSWORD ? { host: e.IMAP_HOST, port: e.IMAP_PORT, user: e.IMAP_USER, password: e.IMAP_PASSWORD } : null;
  return { smtp, imap, from, requireAuth: e.EMAIL_REQUIRE_AUTH !== "0", authservId: e.EMAIL_AUTHSERV_ID?.toLowerCase() };
}
