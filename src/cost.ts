// What a conversation costs, so the public demo can show it and stop before it costs too much.
// Prices are the providers' public list prices, read on 20 Nov 2026 (docs/research.md). Check them before relying on them.

import type Anthropic from "@anthropic-ai/sdk";

const USD_TO_GBP = 0.75; // an assumption, not a live rate; fine for a spending cap

// US dollars per million tokens. Cache writes cost 1.25x input; cache reads 0.1x.
const CLAUDE_USD: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export function claudeGbp(model: string, usage: Anthropic.Usage): number {
  const p = CLAUDE_USD[model] ?? CLAUDE_USD["claude-sonnet-5-5"]; // unknown model: assume the dearer one, so the cap stays safe
  const usd =
    (usage.input_tokens * p.input +
      (usage.cache_creation_input_tokens ?? 0) * p.input * 1.25 +
      (usage.cache_read_input_tokens ?? 0) * p.input * 0.1 +
      usage.output_tokens * p.output) / 1_000_000;
  return usd * USD_TO_GBP;
}

// Twilio, UK. Text: $0.056 per segment sent. Calls: ConversationRelay $0.07/min plus $0.01/min to receive a UK call.
export const TWILIO_GBP = {
  smsSegment: 0.056 * USD_TO_GBP,
  voicePerMinute: (0.07 + 0.01) * USD_TO_GBP,
};
