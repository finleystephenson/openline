// Connects OpenLine to Overthought & Co., the simulated business in the separate Overthink project.
//
// Overthought's engine is plain JavaScript with no Node-only APIs, so the same connector works on a server and in a
// web page: give it a world made by the engine's createWorld. `loadOverthought()` below makes one from a local
// checkout of Overthink, for development.
//
// How OpenLine's three kinds of actor map to Overthought's roles:
//   the AI        -> "assistant"     (looks things up, verifies customers, books, opens cases; can't take payment)
//   the customer  -> "customer"      (their own account: checkout, cancelling, returns), after they've confirmed
//   staff         -> "support_lead"  (refunds, goodwill credit, exceptions), after a colleague has approved
// Overthought enforces its own business rules (stock, return windows, refund limits) whichever role calls.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Connector } from "../../src/core/ports.ts";
import type { ActingAs, ToolSpec } from "../../src/core/types.ts";

/** The parts of an Overthought world this connector uses. */
export type OverthoughtWorld = {
  tools: { name: string; description: string; input_schema: Record<string, unknown>; roles: string[] }[];
  products: { id: string; name: string; variants?: { sku: string; name: string; price: number }[] }[];
  session(opts: { role: string; customer_id?: string | null }): {
    call(tool: string, input: unknown): { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };
    info(): { role: string; customer_id: string | null };
  };
};

const ROLE: Record<ActingAs, string> = { ai: "assistant", customer: "customer", staff: "support_lead" };

export function overthoughtConnector(world: OverthoughtWorld): Connector {
  // One engine session per conversation and actor. Sessions remember who has been verified, so a customer
  // verified once stays verified for the rest of the conversation, as they would with a person.
  const sessions = new Map<string, ReturnType<OverthoughtWorld["session"]>>();
  const sessionFor = (conversationId: string, as: ActingAs, customerRef?: string) => {
    const key = `${conversationId}|${as}|${customerRef ?? ""}`;
    let s = sessions.get(key);
    if (!s) {
      s = world.session({ role: ROLE[as], customer_id: as === "staff" ? null : customerRef ?? null });
      sessions.set(key, s);
    }
    return s;
  };

  return {
    name: "Overthought & Co.",
    async tools(): Promise<ToolSpec[]> {
      const roles = new Set(Object.values(ROLE));
      return world.tools
        .filter((t) => t.roles.some((r) => roles.has(r)))
        .map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));
    },
    async call(tool, input, ctx) {
      const s = sessionFor(ctx.conversationId, ctx.as, ctx.customerRef);
      const before = s.info().customer_id;
      const r = s.call(tool, input);
      if (!r.ok) return { ok: false, error: { code: r.error.code, message: r.error.message } };
      // Verifying a customer, or signing them up, binds the session to them: pass that back so OpenLine knows who
      // the customer is in Overthought's records and their own actions (checkout, returns) run in their name.
      const after = s.info().customer_id;
      return { ok: true, data: r.data, customerRef: after && after !== before ? after : undefined };
    },
  };
}

/** Makes a world from a local Overthink checkout (Node only). The showcase bundles a pinned copy instead. */
export async function loadOverthought(dir: string, size: "demo" | "standard" = "demo"): Promise<OverthoughtWorld> {
  // Overthink's layout has changed once already (engine/ and data/ moved under infrastructure/ and business/ on
  // 23 Nov), so both known layouts are tried. The showcase avoids this entirely by bundling a pinned copy.
  const layouts = [
    { engine: "infrastructure/engine", data: "business/data" },
    { engine: "engine", data: "data" },
  ];
  const found = layouts.find((l) => existsSync(join(dir, l.engine, "all.js")));
  if (!found) throw new Error(`Couldn't find Overthought's engine in ${dir}. Set OVERTHOUGHT_DIR to a checkout of Overthink.`);
  const { createWorld } = await import(pathToFileURL(join(dir, found.engine, "all.js")).href);
  const { loadData } = await import(pathToFileURL(join(dir, found.engine, "load.js")).href);
  return createWorld(loadData(join(dir, found.data), { world: size }));
}
