// A business profile: everything that makes one OpenLine deployment different from another, in one typed object.
// It's TypeScript rather than JSON so rules can look at an action's details ("refunds over £50 need a person"), which
// is the part most systems get wrong: permission usually depends on the amount, not just the kind of action.

import type { Permission } from "./types.ts";

/** A permission, or a function that picks one from the action's input. */
export type Rule = Permission | ((input: any) => Permission);

export type BusinessProfile = {
  name: string;
  /** What the AI knows: the business, how it talks, what matters. Plain Markdown written by a person. */
  knowledge: string;
  /** How the AI introduces itself on its first message. "{business}" becomes the name. It can be reworded, never removed. */
  disclosure?: string;
  /**
   * Who may do what. Keys are tool names, or patterns ending in * ("get_*", or "*" for everything). The most specific
   * key wins. Anything not covered is "never": the AI gets exactly what the business chooses to give it, which can be
   * everything.
   */
  policy: Record<string, Rule>;
  /** Plain-English titles for actions, shown to customers and staff ("Place order: 2 × The Other Umbrella"). */
  titles?: Record<string, (input: any) => string>;
  limits: {
    /** Stop spending on the model for the day after this (public demos). */
    dailySpendUsd: number;
    messagesPerConversation: number;
  };
};

export function defineBusiness(p: BusinessProfile): BusinessProfile {
  return p;
}

export function permissionFor(b: BusinessProfile, tool: string, input: unknown): Permission {
  const rule = ruleFor(b, tool);
  if (rule === undefined) return "never";
  if (typeof rule === "string") return rule;
  try {
    return rule(input);
  } catch {
    return "staff"; // a rule that can't read the input is treated as "ask a person", never as "go ahead"
  }
}

/**
 * The most specific rule wins: an exact tool name beats any pattern, and a longer pattern beats a shorter one.
 * So `{ "*": "auto", "place_order": "customer" }` hands over everything except checkout, in whatever order it's written.
 */
export function ruleFor(b: BusinessProfile, tool: string): Rule | undefined {
  if (Object.hasOwn(b.policy, tool) && !tool.endsWith("*")) return b.policy[tool];
  let best: string | undefined;
  for (const pattern of Object.keys(b.policy)) {
    if (pattern.endsWith("*") && tool.startsWith(pattern.slice(0, -1)) && (!best || pattern.length > best.length)) best = pattern;
  }
  return best === undefined ? undefined : b.policy[best];
}

export function titleFor(b: BusinessProfile, tool: string, input: unknown): string {
  const custom = b.titles?.[tool];
  if (custom) {
    try {
      return custom(input);
    } catch {
      // fall through to the generic title
    }
  }
  const words = tool.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
