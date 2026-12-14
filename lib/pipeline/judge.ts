// The reviewer. It sees the brief, the charter's checks and the output: never the build
// conversation, so it can't be talked into agreeing with the builder. It assumes the work is
// flawed until each check is shown to hold, and grades every check pass or fail.
// Judges sit behind one interface keyed by provider; only "anthropic" exists today, and a
// second provider can be added here without touching the pipeline.

import Anthropic from "@anthropic-ai/sdk";
import { Cost, costOf } from "./pricing";

export type CheckResult = { check: string; pass: boolean; reason: string };
export type Verdict = { pass: boolean; checks: CheckResult[]; notes: string; cost: Cost; model: string };
export type JudgeInput = { brief: string; goal?: string; checks: string[]; output: string; actions: string[] };

export interface Judge {
  provider: string;
  review(input: JudgeInput): Promise<Verdict>;
}

const SYSTEM = `[[stage:verify]] You are a hostile, independent reviewer. You did not write this work and you assume it has flaws until shown otherwise.
Grade the work against each check, one by one. A check passes only if the work clearly satisfies it; if it is unclear, partly met or untestable, it fails. Judge only what is written, never what the author probably meant. Quote or point to the exact part of the work that decides each check.
Answer with ONLY a JSON object: {"checks": [{"check": "<the check, verbatim>", "pass": true|false, "reason": "<one sentence>"}], "notes": "<the single most important fix, or empty>"}`;

class AnthropicJudge implements Judge {
  provider = "anthropic";
  constructor(private client: Anthropic, private model: string) {}

  async review(input: JudgeInput): Promise<Verdict> {
    const user = [
      `BRIEF FROM THE OWNER:\n${input.brief}`,
      input.goal ? `GOAL AS CONFIRMED BY THE OWNER:\n${input.goal}` : "",
      `CHECKS:\n${input.checks.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
      input.actions.length ? `ACTIONS THE AUTHOR WANTS TO TAKE (pending approval; part of the work):\n${input.actions.join("\n")}` : "",
      `THE WORK:\n<<<\n${input.output}\n>>>`,
    ].filter(Boolean).join("\n\n");
    const msg = await this.client.messages.create({ model: this.model, max_tokens: 2000, system: SYSTEM, messages: [{ role: "user", content: user }] });
    const raw = msg.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
    let parsed: { checks?: { check?: string; pass?: boolean; reason?: string }[]; notes?: string } = {};
    try { parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { parsed = {}; }
    // Every charter check gets a result; one the reviewer skipped counts as a fail.
    const checks: CheckResult[] = input.checks.map((c, i) => {
      const r = parsed.checks?.find((x) => x.check?.trim() === c) ?? parsed.checks?.[i];
      return r && typeof r.pass === "boolean"
        ? { check: c, pass: r.pass, reason: String(r.reason ?? "").slice(0, 400) }
        : { check: c, pass: false, reason: "The reviewer gave no verdict on this check." };
    });
    return { pass: checks.every((c) => c.pass), checks, notes: String(parsed.notes ?? "").slice(0, 600), cost: costOf(this.model, msg.usage), model: this.model };
  }
}

export function judgeFor(cfg: { provider: string; model: string }, client: Anthropic): Judge {
  switch (cfg.provider) {
    case "anthropic":
      return new AnthropicJudge(client, cfg.model);
    default:
      throw new Error(`No reviewer for provider "${cfg.provider}" yet.`);
  }
}
