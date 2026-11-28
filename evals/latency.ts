// Measures how long a caller waits for the first words on the phone channel, through the real core and the voice
// model, and whether the cached instructions are being reused. Costs a few model calls. Usage: pnpm latency
import { createRuntime } from "../src/runtime.ts";
import { loadSettings } from "../src/settings.ts";

// Never text anyone from a measurement run.
const env: Record<string, string | undefined> = { ...process.env, DATABASE_PATH: ":memory:" };
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_NUMBER", "PUBLIC_URL", "HANDOVER_PHONE"]) delete env[k];
const settings = loadSettings(env);
if (!settings.env.ANTHROPIC_API_KEY) {
  console.error("Set ANTHROPIC_API_KEY in .env first.");
  process.exit(1);
}

const questions = ["What do you do?", "Are you open on Saturday?", "Do you do MOTs on vans?", "How do I book?", "Can I get a courtesy car?", "How much is a service?"];
const waits: number[] = [];
for (const q of questions) {
  // A fresh conversation each time, so every question is a first turn.
  const rt = createRuntime(settings);
  const { conversation } = await rt.openline.open({ phone: "+447700900" + String(Math.random()).slice(2, 5) });
  const t0 = performance.now(); let first = 0;
  await rt.openline.customerSays(conversation.id, "voice", q, () => { if (!first) first = performance.now() - t0; });
  waits.push(Math.round(first));
  console.log(`${String(Math.round(first)).padStart(5)} ms  $${(await rt.store.spendToday()).toFixed(5)}  "${q}"`);
}
waits.sort((a, b) => a - b);
console.log(`median ${waits[Math.floor(waits.length / 2)]} ms, worst ${waits.at(-1)} ms`);
