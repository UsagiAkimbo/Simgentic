// Usage and credits: what every Claude API call Simgentic makes costs, and how that compares with
// the household's monthly budget and its Anthropic credit balance.
//
// Simgentic keeps its own ledger, because Anthropic's usage and cost endpoints need an Admin API
// key, which individual Console accounts can't have. Costs come from the token counts each API
// response reports (lib/pipeline/pricing.ts), priced at list rates without prompt-caching
// discounts, so the ledger never under-reports.
//
// Stored in lib/db.ts:
//   members/<member>/usage/<YYYY-MM>   one member's month: total, by agent, by activity, by day, tokens
//   usage-lifetime                     the household's running total since the ledger began
//   billing                            monthly budget, whether to stop at it, the credit balance
//
// Credits: the owner types the balance shown in the Claude Console (Billing). Simgentic remembers
// the lifetime total at that moment, so "credits left" = that balance minus everything spent
// since. It is an estimate: anything else using the same API key isn't counted.

import { safeId, store } from "./db";
import { loadMembers } from "./household";
import type { Cost } from "./pipeline/pricing";

export const ACTIVITIES = ["chat", "call", "work", "growth", "meeting", "art"] as const;
export type UsageActivity = (typeof ACTIVITIES)[number];
export const ACTIVITY_LABELS: Record<UsageActivity, string> = {
  chat: "Talking with agents",
  call: "Phone calls (real and practice)",
  work: "Work orders",
  growth: "Agent life (sleep, practice, huddles)",
  meeting: "Agency meetings",
  art: "Images & video (easel)",
};

export type MonthUsage = {
  month: string;
  totalUsd: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  byAgent: Record<string, { name: string; usd: number }>;
  byActivity: Partial<Record<UsageActivity, number>>;
  days: Record<string, number>;
};

export type Billing = {
  monthlyBudgetUsd: number;
  /** Refuse new paid work once the month's spend reaches the budget. */
  stopAtBudget: boolean;
  credits: { balanceUsd: number; setAt: string; lifetimeAtSet: number } | null;
};

export const BUDGET_MIN = 1;
export const BUDGET_MAX = 1000;
const DEFAULT_BILLING: Billing = { monthlyBudgetUsd: 50, stopAtBudget: true, credits: null };

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
export const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);
const dayOf = (d = new Date()) => d.toISOString().slice(0, 10);
const monthKey = (member: string, month: string) => `members/${safeId(member)}/usage/${month}`;

const blankMonth = (month: string): MonthUsage => ({
  month, totalUsd: 0, calls: 0, inputTokens: 0, outputTokens: 0, searches: 0, byAgent: {}, byActivity: {}, days: {},
});

/** Record what one or more API calls cost. Never throws: a ledger hiccup must not break the reply. */
export async function recordSpend(member: string, e: { agentId: string; agentName?: string; activity: UsageActivity; cost: Cost; calls?: number }) {
  const usd = e.cost.usd;
  if (!(usd > 0)) return;
  try {
    const now = new Date();
    const month = monthOf(now);
    await store.update<MonthUsage>(monthKey(member, month), () => blankMonth(month), (m) => {
      m.totalUsd = r6(m.totalUsd + usd);
      m.calls += e.calls ?? 1;
      m.inputTokens += e.cost.inputTokens;
      m.outputTokens += e.cost.outputTokens;
      m.searches += e.cost.searches;
      const a = (m.byAgent[e.agentId] ??= { name: e.agentName || e.agentId, usd: 0 });
      if (e.agentName) a.name = e.agentName;
      a.usd = r6(a.usd + usd);
      m.byActivity[e.activity] = r6((m.byActivity[e.activity] ?? 0) + usd);
      const d = dayOf(now);
      m.days[d] = r6((m.days[d] ?? 0) + usd);
    });
    await store.update<{ totalUsd: number }>("usage-lifetime", () => ({ totalUsd: 0 }), (l) => { l.totalUsd = r6(l.totalUsd + usd); });
  } catch (err) {
    console.error("[usage] could not record spend:", err instanceof Error ? err.message : err);
  }
}

export async function memberMonth(member: string, month = monthOf()): Promise<MonthUsage> {
  return (await store.get<MonthUsage>(monthKey(member, month))) ?? blankMonth(month);
}

/** Every member's month, and the household total. */
export async function householdMonth(month = monthOf()) {
  const members = await loadMembers();
  const rows = await Promise.all(members.map(async (m) => ({ id: m.id, name: m.name, usage: await memberMonth(m.id, month) })));
  const totalUsd = r6(rows.reduce((s, r) => s + r.usage.totalUsd, 0));
  return { month, totalUsd, members: rows };
}

export async function loadBilling(): Promise<Billing> {
  const b = await store.get<Partial<Billing>>("billing");
  const budget = Number(b?.monthlyBudgetUsd);
  return {
    monthlyBudgetUsd: budget >= BUDGET_MIN && budget <= BUDGET_MAX ? budget : DEFAULT_BILLING.monthlyBudgetUsd,
    stopAtBudget: typeof b?.stopAtBudget === "boolean" ? b.stopAtBudget : DEFAULT_BILLING.stopAtBudget,
    credits: b?.credits && Number.isFinite(b.credits.balanceUsd) ? b.credits : null,
  };
}

export async function saveBilling(change: { monthlyBudgetUsd?: number; stopAtBudget?: boolean; creditsUsd?: number | null }) {
  const b = await loadBilling();
  if (change.monthlyBudgetUsd !== undefined) {
    const v = Math.round(Number(change.monthlyBudgetUsd) * 100) / 100;
    if (!(v >= BUDGET_MIN && v <= BUDGET_MAX)) throw new Error(`The monthly budget must be between $${BUDGET_MIN} and $${BUDGET_MAX}.`);
    b.monthlyBudgetUsd = v;
  }
  if (change.stopAtBudget !== undefined) b.stopAtBudget = Boolean(change.stopAtBudget);
  if (change.creditsUsd === null) b.credits = null;
  else if (change.creditsUsd !== undefined) {
    const v = Math.round(Number(change.creditsUsd) * 100) / 100;
    if (!(v >= 0 && v <= 100000)) throw new Error("Enter the credit balance in dollars, as the Claude Console shows it.");
    const life = (await store.get<{ totalUsd: number }>("usage-lifetime"))?.totalUsd ?? 0;
    b.credits = { balanceUsd: v, setAt: new Date().toISOString(), lifetimeAtSet: life };
  }
  await store.put("billing", b);
  return b;
}

/** The funds picture for the HUD and the usage panel. */
export async function funds() {
  const [billing, month, life] = await Promise.all([loadBilling(), householdMonth(), store.get<{ totalUsd: number }>("usage-lifetime")]);
  const lifetime = life?.totalUsd ?? 0;
  const creditsLeftUsd = billing.credits ? r6(billing.credits.balanceUsd - (lifetime - billing.credits.lifetimeAtSet)) : null;
  return {
    month: month.month,
    spentUsd: month.totalUsd,
    budgetUsd: billing.monthlyBudgetUsd,
    leftUsd: r6(Math.max(0, billing.monthlyBudgetUsd - month.totalUsd)),
    stopAtBudget: billing.stopAtBudget,
    creditsLeftUsd,
    creditsSetAt: billing.credits?.setAt ?? null,
    creditsBalanceUsd: billing.credits?.balanceUsd ?? null,
  };
}

/**
 * Before any paid call: null if it may go ahead, otherwise a plain sentence saying why not.
 * Stops at the monthly budget (when the owner wants that) and when estimated credits run out.
 */
export async function spendBlock(): Promise<string | null> {
  const f = await funds();
  if (f.stopAtBudget && f.spentUsd >= f.budgetUsd) {
    return `This month's budget of $${f.budgetUsd.toFixed(2)} is used up. The household owner can raise it under Usage & credits.`;
  }
  if (f.creditsLeftUsd !== null && f.creditsLeftUsd <= 0) {
    return "Your Anthropic credits look used up. Add credits in the Claude Console, then update the balance under Usage & credits.";
  }
  return null;
}
