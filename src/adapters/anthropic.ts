// The Anthropic model provider.
//
// Two rules shape this file:
//   1. The transcript is append-only. Claude's thinking blocks are signed against everything before them, so the
//      history sent back must be exactly what was sent before plus new messages. That's why the provider, not the
//      core, owns this transcript, and why nothing here ever rewrites an earlier message.
//   2. The instructions and tool list never change within a conversation (the core guarantees it), so they cache.
//
// Defaults follow measurements from the prototype: Sonnet 5.5 on web and text (better at following the rules),
// Haiku 5.5 on the phone (first words in about 0.6 s against Sonnet's 1.6 s).

import Anthropic from "@anthropic-ai/sdk";
import type { ModelProvider, ModelStep } from "../core/ports.ts";

type Msg = Anthropic.Beta.BetaMessageParam;

// US dollars per million tokens: input, output, cache read, cache write (5-minute). From Anthropic's price list.
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};

export function anthropic(opts: {
  model?: string;
  /** "low" suits the phone; "medium" follows multi-step rules more reliably in chat. */
  effort?: "low" | "medium" | "high";
  /** Skip the thinking step entirely, for the lowest latency (phone). Haiku only accepts this. */
  fast?: boolean;
  apiKey?: string;
  client?: Anthropic;
} = {}): ModelProvider {
  const model = opts.model ?? "claude-sonnet-5-5";
  const client = opts.client ?? new Anthropic({ apiKey: opts.apiKey });
  const thinking: Anthropic.Beta.BetaThinkingConfigParam = opts.fast
    ? model.startsWith("claude-haiku") ? { type: "disabled" } : { type: "between_tools" }
    : { type: "adaptive" };

  return {
    name: `anthropic:${model}`,
    async step(req): Promise<ModelStep> {
      const transcript = [...(req.transcript as Msg[])];
      for (const i of req.input) {
        transcript.push(
          i.kind === "text"
            ? { role: "user", content: [{ type: "text", text: i.text }] }
            : { role: "user", content: i.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.callId, content: r.content, is_error: r.isError })) },
        );
      }

      const stream = client.beta.messages.stream({
        model,
        max_tokens: 4000,
        system: req.system,
        // eager_input_streaming: tool inputs arrive as they're written; the business system validates them on use.
        tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })),
        messages: transcript,
        thinking,
        output_config: { effort: opts.effort ?? (opts.fast ? "low" : "medium") },
        cache_control: { type: "ephemeral" }, // caches instructions, tools and history up to the newest message
        // If the model declines for policy reasons, the API retries on its default substitute (no-op where unsupported).
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      stream.on("text", (d) => req.onText?.(d));
      const msg = await stream.finalMessage();
      const costUsd = cost(model, msg.usage);

      if (msg.stop_reason === "refusal") {
        // Don't keep a cut-off reply. A plain line of our own keeps the history valid for the next turn.
        transcript.push({ role: "assistant", content: [{ type: "text", text: "(I couldn't help with that.)" }] });
        return { transcript, text: "", calls: [], stop: "refused", costUsd };
      }

      let content = msg.content as Anthropic.Beta.BetaContentBlockParam[];
      if (msg.stop_reason === "max_tokens") {
        // A tool call cut off mid-way has incomplete input: never run it, and drop it so no result is owed.
        content = content.filter((b) => b.type !== "tool_use");
      }
      if (content.length === 0) content = [{ type: "text", text: "…" }];
      transcript.push({ role: "assistant", content });

      const text = msg.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.Beta.BetaTextBlock).text).join("");
      const calls = msg.stop_reason === "tool_use"
        ? msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use").map((b) => ({ callId: b.id, name: b.name, input: b.input }))
        : [];
      return { transcript, text, calls, stop: msg.stop_reason === "max_tokens" ? "limit" : calls.length ? "tools" : "done", costUsd };
    },
  };
}

function cost(model: string, u: Anthropic.Beta.BetaUsage): number {
  const [inp, out, read, write] = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  return ((u.input_tokens ?? 0) * inp + (u.output_tokens ?? 0) * out + (u.cache_read_input_tokens ?? 0) * read + (u.cache_creation_input_tokens ?? 0) * write) / 1e6;
}
