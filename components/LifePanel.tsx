"use client";

import { useEffect, useState } from "react";
import { useDemo } from "@/lib/demo/context";

// Agent life & budget (app/api/growth): the household's daily cap for growth activities, what
// it pays for, and what the agents have been up to. Opened from the game menu.

type Budget = { capUsd: number; spentUsd: number; leftUsd: number; min: number; max: number; canEdit: boolean };
type Status = { agentId: string; name: string; needs: { energy: number; memory: number; practice: number; teamwork: number | null }; backlog: number };

const money = (n: number) => `$${n.toFixed(2)}`;

export default function LifePanel({ autonomy, lastActivity, onClose, onHomeChanged }: {
  autonomy: string;
  lastActivity: string | null;
  onClose: () => void;
  onHomeChanged?: () => void;
}) {
  const demo = useDemo();
  const [budget, setBudget] = useState<Budget | null>(null);
  const [cap, setCap] = useState(1);
  const [agents, setAgents] = useState<Status[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/growth?budget=1", { cache: "no-store" }).then((r) => r.json()).then((j: Budget) => { setBudget(j); setCap(j.capUsd); }).catch(() => setError("Couldn't load the budget."));
    fetch("/api/growth?status=1", { cache: "no-store" }).then((r) => r.json()).then((j) => setAgents(j.agents ?? [])).catch(() => {});
  }, []);

  async function save() {
    setError(null);
    const r = await fetch("/api/growth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "budget", capUsd: cap }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't save."); return; }
    setBudget(j); setSaved(true); setTimeout(() => setSaved(false), 1500);
  }

  const running = autonomy === "play" || autonomy === "fast";
  const Bar = ({ label, v }: { label: string; v: number | null }) => v === null ? null : (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-16 text-slate-400">{label}</span>
      <div className="h-2 flex-1 rounded-full bg-slate-700"><div className={`h-2 rounded-full ${v < 0.25 ? "bg-red-400" : v < 0.5 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: `${Math.round(v * 100)}%` }} /></div>
    </div>
  );

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">Agent life &amp; budget</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        <p className="mb-3 text-slate-300">
          Between work orders, your hired agents keep themselves sharp around town. At the <b>Library</b> they study: they sort what they learned from recent work into notes and lessons. At the <b>Gym</b> they practise: a drill on the check they fail most. At the <b>Coffee Shop</b> they huddle with a teammate about what each needs from the other. Nights at the <b>Apartment</b> restore their energy, and the <b>Park</b> is just for a break. Agents you haven&apos;t hired stay grey: they wander the town too, but never use the AI. Nothing retrains the AI model: they rewrite their own memory, a reviewer screens every lesson, and you can delete any of it from an agent&apos;s Memory tab.
        </p>
        <div className={`mb-4 rounded-lg p-3 ${running ? "bg-emerald-500/10 text-emerald-100" : "bg-slate-800 text-slate-300"}`}>
          {running ? "Agent life is on: it runs while Simgentic is open and the clock is on Play or Fast." : "Agent life is paused. Press Play or Fast on the clock to let agents go about their day while Simgentic is open."}
          {lastActivity && <div className="mt-1 text-xs opacity-80">Latest: {lastActivity}</div>}
        </div>

        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        {budget && (
          <section className="mb-4 space-y-2 rounded-lg bg-slate-800/60 p-3">
            <div className="flex items-baseline gap-2">
              <label htmlFor="cap" className="font-semibold">Daily growth budget</label>
              <span className="ml-auto text-lg font-semibold text-emerald-300">{money(cap)} / day</span>
            </div>
            <input id="cap" type="range" min={budget.min} max={budget.max} step={0.25} value={cap} disabled={!budget.canEdit}
              onChange={(e) => setCap(Number(e.target.value))} className="w-full accent-sky-400" />
            <div className="flex justify-between text-xs text-slate-500"><span>{money(budget.min)}</span><span>{money(budget.max)}</span></div>
            <p className="text-xs text-slate-300">
              The most your whole household&apos;s agents may spend on the Claude API each day (midnight to midnight, UTC) to study, practise and huddle. Once it&apos;s used up they stop until tomorrow. Talks, calls and work orders you start yourself don&apos;t count against it, but everything counts toward the monthly budget under Usage &amp; credits. A practice drill costs about 3 to 6 cents, studying recent work about 1 to 3 cents and a huddle about 1 cent. Sleep, park breaks and visits with nothing to do cost nothing.
              {" "}At {money(cap)} that&apos;s roughly {Math.max(1, Math.floor(cap / 0.04))} activities a day.
            </p>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>Today: {money(budget.spentUsd)} spent, {money(budget.leftUsd)} left.</span>
              {budget.canEdit ? (
                <button type="button" onClick={save} disabled={cap === budget.capUsd} className="ml-auto rounded-md bg-sky-500 px-3 py-1.5 text-sm font-semibold text-slate-950 disabled:opacity-40">{saved ? "Saved" : "Save"}</button>
              ) : <span className="ml-auto">Only the household owner can change it.</span>}
            </div>
          </section>
        )}

        {demo && <p className="mb-4 text-xs text-slate-400">Demo: agents stroll around town, but nothing is learned and the money is pretend.</p>}
        {!demo && <Home canEdit={budget?.canEdit ?? false} onChanged={onHomeChanged} />}

        <section className="space-y-2">
          <div className="text-xs uppercase tracking-wide text-slate-400">Your agents</div>
          {agents.length === 0 && <p className="text-slate-400">No agents yet. Tap Hire to bring one in.</p>}
          {agents.map((a) => (
            <div key={a.agentId} className="rounded-lg bg-slate-800/50 p-3">
              <div className="mb-1 flex items-center"><b className="flex-1">{a.name}</b>{a.backlog > 0 && <span className="text-xs text-slate-400">{a.backlog} work order{a.backlog > 1 ? "s" : ""} to study</span>}</div>
              <Bar label="Energy" v={a.needs.energy} />
              <Bar label="Memory" v={a.needs.memory} />
              <Bar label="Practice" v={a.needs.practice} />
              <Bar label="Teamwork" v={a.needs.teamwork} />
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

// Home: where the household is, for the weather the agents see out the window (US places, from
// the National Weather Service) and for "what's the weather" questions.
function Home({ canEdit, onChanged }: { canEdit: boolean; onChanged?: () => void }) {
  const [place, setPlace] = useState("");
  const [now, setNow] = useState<{ tempF: number | null; summary: string; place: string } | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/weather", { cache: "no-store" }).then((r) => r.json()).then((j) => { setHome(j.home?.place ?? null); setNow(j.now ?? null); }).catch(() => {});
  }, []);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await fetch("/api/weather", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "Couldn't save."); return; }
    setHome(j.home?.place ?? null); setNow(j.now ?? null); setPlace(""); onChanged?.();
  }
  return (
    <section className="mb-4 rounded-lg bg-slate-800/50 p-3">
      <div className="mb-1 font-semibold">Home</div>
      <p className="mb-2 text-xs text-slate-400">Your agents glance out the window now and then and see the weather here. US cities, addresses and ZIP codes, from the National Weather Service.</p>
      <p className="mb-2">{home ? <>Home is <b>{home}</b>{now && now.tempF !== null ? <>: {now.tempF}°F, {now.summary.toLowerCase()}</> : null}.</> : "No home set yet."}</p>
      {canEdit ? (
        <form onSubmit={save} className="flex gap-2">
          <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="City and state, or ZIP" aria-label="Home location"
            className="min-w-0 flex-1 rounded-md bg-slate-800 px-3 py-2 text-slate-100 ring-1 ring-white/10 focus:outline-none focus:ring-sky-400" />
          <button type="submit" disabled={busy || !place.trim()} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">{busy ? "Finding…" : "Set home"}</button>
        </form>
      ) : <p className="text-xs text-slate-500">Only the household owner can change it.</p>}
      {error && <div className="mt-2 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
    </section>
  );
}
