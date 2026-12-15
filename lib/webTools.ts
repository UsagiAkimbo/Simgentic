// Web access for agents: Claude's own server-side tools, run by Anthropic, so they work the same
// on the website, the desktop app and the phone app.
//   web_search  finds pages ($10 per 1,000 searches, counted in lib/usage.ts via costOf)
//   web_fetch   reads a page Claude has already seen a link to (no extra charge beyond tokens).
//               It can only open URLs that appeared in the conversation or in search results,
//               which keeps an agent holding contacts or medications from leaking them through a
//               made-up link.
// The basic versions are used on purpose: newer ones (2026-02+) default to being called from
// code execution, which linked billing can't bill.

import type Anthropic from "@anthropic-ai/sdk";
import { addCost, Cost, costOf, zeroCost } from "./pipeline/pricing";

export const WEB_TOOLS: Anthropic.ToolUnion[] = [
  { type: "web_search_20250305", name: "web_search", max_uses: 5 },
  { type: "web_fetch_20250910", name: "web_fetch", max_uses: 4, max_content_tokens: 20000 } as unknown as Anthropic.ToolUnion,
];

export const WEB_GUIDANCE =
  "You can search the web and read web pages. Use them when a question needs current or specific " +
  "facts you aren't sure of (prices, hours, news, phone numbers, drug information, rules). Say briefly " +
  "where a fact came from. Never paste private details (contacts, health, money) into a search.";

export type Source = { url: string; title: string };

/**
 * One assistant reply with web access: keeps going through pause_turn (long searches) and returns
 * the reply text, the pages it used, and the total cost.
 */
export async function replyWithWeb(
  anthropic: Anthropic,
  params: { model: string; max_tokens: number; system: string; messages: Anthropic.MessageParam[] },
): Promise<{ text: string; sources: Source[]; cost: Cost }> {
  const messages = [...params.messages];
  let cost = zeroCost();
  const parts: string[] = [];
  const seen = new Map<string, Source>();
  for (let i = 0; i < 4; i++) {
    const msg = await anthropic.messages.create({ ...params, messages, tools: WEB_TOOLS });
    cost = addCost(cost, costOf(params.model, msg.usage));
    for (const b of msg.content) {
      if (b.type === "text") {
        parts.push(b.text);
        for (const c of b.citations ?? []) {
          if ("url" in c && typeof c.url === "string" && !seen.has(c.url)) seen.set(c.url, { url: c.url, title: ("title" in c && c.title) || c.url });
        }
      }
    }
    if (msg.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: msg.content }); // send it back unchanged to continue
  }
  return { text: parts.join("").trim(), sources: [...seen.values()].slice(0, 8), cost };
}
