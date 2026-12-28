"use client";

import { useCallback, useEffect, useState } from "react";
import { useDemo } from "@/lib/demo/context";

// Usage & credits (app/api/usage, lib/usage.ts): what the household's agents have cost on the
// Claude API this month, the monthly budget, and an estimate of the Anthropic credits left.
// Opened by tapping the funds bar or from the game menu.

type Funds = {
  month: string; spentUsd: number; budgetUsd: number; leftUsd: number; stopAtBudget: boolean;
  creditsLeftUsd: number | null; creditsSetAt: string | null; creditsBalanceUsd: number | null;
};
type MonthUsage = {
  month: string; totalUsd: number; calls: number; inputTokens: number; outputTokens: number; searches: number;
  byAgent: Record<string, { name: string; usd: number }>; byActivity: Record<string, number>; days: Record<string, number>;
};
type Data = {
  funds: Funds; month: string; householdUsd: number; canEdit: boolean; limits: { min: number; max: number };
  members: { id: string; name: string; usage: MonthUsage }[]; activityLabels: Record<string, string>;
};

const money = (n: number) => (n > 0 && n < 0.01 ? "under $0.01" : `$${n.toFixed(2)}`);
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const shift = (m: string, by: number) => { const d = new Date(`${m}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + by); return d.toISOString().slice(0, 7); };

export default function UsagePanel({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const demo = useDemo();
  const [data, setData] = useState<Data | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [budget, setBudget] = useState("");
  const [credits, setCredits] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (m: string | null) => {
    const r = await fetch(`/api/usage${m ? `?month=${m}` : ""}`, { cache: "no-store" });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { setError(j?.error ?? "Couldn't load usage."); return; }
    setData(j); setMonth(j.month); setBudget(String(j.funds.budgetUsd));
  }, []);
  useEffect(() => { load(null); }, [load]);

  async function save(change: Record<string, unknown>, done: string) {
    setBusy(true); setError(null);
    const r = await fetch("/api/usage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "Couldn't save that."); return; }
    setNote(done); setTimeout(() => setNote(null), 2000);
    setCredits("");
    await load(month); onChanged();
  }

  const f = data?.funds;
  const current = data && f && data.month === f.month;
  const usage = data?.members ?? [];
  // Merge everyone shown into one view of agents, activities and days.
  const agents: Record<string, { name: string; usd: number }> = {};
  const acts: Record<string, number> = {};
  const days: Record<string, number> = {};
  let tin = 0, tout = 0, calls = 0, searches = 0;
  for (const m of usage) {
    for (const [id, a] of Object.entries(m.usage.byAgent)) { const k = `${m.id}/${id}`; agents[k] = { name: usage.length > 1 ? `${a.name} · ${m.name}` : a.name, usd: a.usd }; }
    for (const [k, v] of Object.entries(m.usage.byActivity)) acts[k] = (acts[k] ?? 0) + v;
    for (const [k, v] of Object.entries(m.usage.days)) days[k] = (days[k] ?? 0) + v;
    tin += m.usage.inputTokens; tout += m.usage.outputTokens; calls += m.usage.calls; searches += m.usage.searches;
  }
  const shownTotal = usage.reduce((s, m) => s + m.usage.totalUsd, 0);
  const agentRows = Object.entries(agents).sort((a, b) => b[1].usd - a[1].usd);
  const actRows = Object.entries(acts).sort((a, b) => b[1] - a[1]);
  const dayKeys = month ? Array.from({ length: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`) : [];
  const maxDay = Math.max(0.0001, ...dayKeys.map((d) => days[d] ?? 0));
  const pct = f ? Math.min(100, (f.spentUsd / Math.max(0.01, f.budgetUsd)) * 100) : 0;

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">Usage &amp; credits</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        {!data || !f ? <p className="text-slate-400">Loading…</p> : (
          <>
            {/* This month against the budget */}
            <section className="mb-4 rounded-lg bg-slate-800/60 p-3">
              <div className="flex items-baseline gap-2">
                <span className="font-semibold">{monthName(f.month)}</span>
                <span className="ml-auto text-lg font-semibold text-emerald-300">{money(f.leftUsd)} left</span>
              </div>
              <div className="my-2 h-2 rounded-full bg-slate-700"><div className={`h-2 rounded-full ${pct >= 100 ? "bg-red-400" : pct >= 80 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: `${pct}%` }} /></div>
              <div className="text-xs text-slate-300">{money(f.spentUsd)} spent of a {money(f.budgetUsd)} monthly budget, by the whole household.{f.stopAtBudget ? " Agents stop taking paid work when it runs out." : " Agents keep working past it."}</div>
              {demo ? <div className="mt-2 text-xs text-slate-400">Demo: this is pretend money. The amounts are close to what jobs like these really cost.</div> : f.creditsLeftUsd !== null ? (
                <div className="mt-2 text-xs text-slate-300">
                  Anthropic credits left: <b className={f.creditsLeftUsd <= 1 ? "text-red-300" : "text-slate-100"}>about {money(Math.max(0, f.creditsLeftUsd))}</b>
                  {" "}(you entered {money(f.creditsBalanceUsd ?? 0)} on {new Date(f.creditsSetAt!).toLocaleDateString()}, minus what Simgentic has spent since).
                </div>
              ) : (
                <div className="mt-2 text-xs text-slate-400">Credits aren&apos;t set. Enter your balance below to see an estimate of what&apos;s left.</div>
              )}
            </section>

            {/* Settings (owner) */}
            {data.canEdit ? (
              <section className="mb-4 space-y-3 rounded-lg bg-slate-800/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="budget" className="w-40 font-semibold">Monthly budget</label>
                  <span className="text-slate-400">$</span>
                  <input id="budget" type="number" min={data.limits.min} max={data.limits.max} step={1} value={budget} onChange={(e) => setBudget(e.target.value)}
                    className="w-24 rounded-md bg-slate-800 px-2 py-1.5 ring-1 ring-white/10" />
                  <button type="button" disabled={busy || Number(budget) === f.budgetUsd} onClick={() => save({ monthlyBudgetUsd: Number(budget) }, "Budget saved.")}
                    className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">Save</button>
                </div>
                <label className="flex items-center gap-2 text-slate-300">
                  <input type="checkbox" checked={f.stopAtBudget} disabled={busy} onChange={(e) => save({ stopAtBudget: e.target.checked }, e.target.checked ? "Agents will stop at the budget." : "Agents will keep working past the budget.")} className="accent-sky-400" />
                  Stop paid work when the month&apos;s budget is used up
                </label>
                {!demo && <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                  <label htmlFor="credits" className="w-40 font-semibold">Credit balance</label>
                  <span className="text-slate-400">$</span>
                  <input id="credits" type="number" min={0} step={0.01} placeholder={f.creditsBalanceUsd !== null ? "new balance" : "e.g. 25.00"} value={credits} onChange={(e) => setCredits(e.target.value)}
                    className="w-28 rounded-md bg-slate-800 px-2 py-1.5 ring-1 ring-white/10" />
                  <button type="button" disabled={busy || credits === ""} onClick={() => save({ creditsUsd: Number(credits) }, "Balance saved.")}
                    className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">Set</button>
                  {f.creditsBalanceUsd !== null && <button type="button" disabled={busy} onClick={() => save({ creditsUsd: null }, "Credits cleared.")} className="rounded-md px-2 py-1.5 text-slate-400 hover:bg-white/10">Clear</button>}
                </div>}
                {!demo && <p className="text-xs text-slate-400">
                  Copy the balance from the Billing page of the Claude Console (platform.claude.com) whenever you add credits. Anthropic doesn&apos;t let individual accounts read it automatically, so Simgentic counts down from what you enter. Other apps using the same API key aren&apos;t counted.
                </p>}
                {note && <p className="text-xs text-emerald-300">{note}</p>}
              </section>
            ) : (
              <p className="mb-4 text-xs text-slate-400">Only the household owner can change the budget or credits.</p>
            )}

            {/* The month in detail */}
            <div className="mb-2 flex items-center gap-2">
              <button type="button" onClick={() => month && load(shift(month, -1))} className="rounded-md px-2 py-1 text-slate-300 hover:bg-white/10" aria-label="Previous month">‹</button>
              <span className="font-semibold">{month && monthName(month)}{usage.length === 1 && data.members[0]?.id && !data.canEdit ? " · you" : ""}</span>
              <button type="button" disabled={!!current} onClick={() => month && load(shift(month, 1))} className="rounded-md px-2 py-1 text-slate-300 hover:bg-white/10 disabled:opacity-30" aria-label="Next month">›</button>
              <span className="ml-auto text-slate-300">{money(shownTotal)}{!data.canEdit && ` of ${money(data.householdUsd)} household`}</span>
            </div>

            <div className="mb-4 flex h-16 items-end gap-px rounded-lg bg-slate-800/40 p-2" aria-label="Spend per day">
              {dayKeys.map((d) => {
                const v = days[d] ?? 0;
                return <div key={d} title={`${d}: ${money(v)}`} className={`flex-1 rounded-sm ${v > 0 ? "bg-sky-400" : "bg-slate-700/60"}`} style={{ height: `${Math.max(4, (v / maxDay) * 100)}%` }} />;
              })}
            </div>

            {shownTotal === 0 ? <p className="mb-2 text-slate-400">Nothing spent this month yet.</p> : (
              <div className="grid gap-4 sm:grid-cols-2">
                <section>
                  <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">By agent</div>
                  {agentRows.map(([k, a]) => <div key={k} className="flex justify-between py-0.5"><span className="truncate pr-2">{a.name}</span><span className="text-slate-300">{money(a.usd)}</span></div>)}
                </section>
                <section>
                  <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">By activity</div>
                  {actRows.map(([k, v]) => <div key={k} className="flex justify-between py-0.5"><span className="truncate pr-2">{data.activityLabels[k] ?? k}</span><span className="text-slate-300">{money(v)}</span></div>)}
                </section>
              </div>
            )}
            {data.canEdit && usage.length > 1 && shownTotal > 0 && (
              <section className="mt-4">
                <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">By person</div>
                {usage.map((m) => <div key={m.id} className="flex justify-between py-0.5"><span>{m.name}</span><span className="text-slate-300">{money(m.usage.totalUsd)}</span></div>)}
              </section>
            )}
            {!demo && <p className="mt-4 text-xs text-slate-500">
              {calls} API call{calls === 1 ? "" : "s"} · {tokens(tin)} tokens in · {tokens(tout)} out{searches ? ` · ${searches} web searches` : ""}. Priced at Anthropic&apos;s list rates without caching discounts, so real charges can only be lower.
            </p>}
          </>
        )}
      </div>
    </div>
  );
}
