// What each pipeline call costs, from the usage the API returns.
// Prices per million tokens, from platform.claude.com/docs/en/about-claude/pricing (checked
// 2026-12-13). Web search is $10 per 1,000 searches. Prompt caching discounts are not counted, so
// the figure is an upper bound. Unknown models are priced as Opus so costs are never understated.

import type Anthropic from "@anthropic-ai/sdk";

type Price = { in: number; out: number };
const PRICES: Record<string, Price> = {
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-fable-5-2": { in: 8, out: 40 },
};
const HAIKU_SMALL: Price = { in: 0.1, out: 0.5 }; // prompts up to 100,000 tokens
const HAIKU_LARGE: Price = { in: 0.5, out: 2.5 };
const FALLBACK: Price = PRICES["claude-opus-5-5"];
const PER_SEARCH = 0.01;

export type Cost = { inputTokens: number; outputTokens: number; searches: number; usd: number };

export const zeroCost = (): Cost => ({ inputTokens: 0, outputTokens: 0, searches: 0, usd: 0 });

export function costOf(model: string, usage: Anthropic.Usage | undefined): Cost {
  if (!usage) return zeroCost();
  const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const output = usage.output_tokens ?? 0;
  const searches = usage.server_tool_use?.web_search_requests ?? 0;
  const p = model === "claude-haiku-5-5" ? (input > 100_000 ? HAIKU_LARGE : HAIKU_SMALL) : PRICES[model] ?? FALLBACK;
  const usd = (input * p.in + output * p.out) / 1_000_000 + searches * PER_SEARCH;
  return { inputTokens: input, outputTokens: output, searches, usd };
}

export function addCost(a: Cost, b: Cost): Cost {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    searches: a.searches + b.searches,
    usd: Math.round((a.usd + b.usd) * 1e6) / 1e6,
  };
}
