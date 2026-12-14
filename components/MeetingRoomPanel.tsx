"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StageEvent } from "./WorkOrderPanel";

// The Agency meeting room (app/api/agency): give the whole team a goal. The lead plans one
// assignment per agent with a part to play, in rounds; each runs as a work order. The panel
// drives the rounds (starting each assignment once the rounds before it have ended) and asks
// the lead for minutes at the end. Autonomy: the Agency's default, or a choice for this goal.

type Autonomy = "hands-on" | "plan" | "go";
type Assignment = { slot: string; title: string; agentId: string; brief: string; why: string; round: number; taskId?: string };
type Progress = { slot: string; status: string; stage?: string; waitingFor?: string; pass?: boolean };
type Goal = {
  id: string; goal: string; choice: Autonomy | "default"; autonomy: Autonomy;
  status: "planning" | "waiting" | "working" | "wrapping" | "done" | "cancelled" | "failed";
  plan?: { summary: string; assignments: Assignment[] }; minutes?: string; error?: string;
  cost: { usd: number }; createdAt: string; progress: Progress[];
};
type Agency = { floor: number; name: string; firm: string; roster: { slot: string; title: string; agentId: string }[] };

const ENDED = new Set(["done", "rejected", "cancelled", "failed"]);
const TONE: Record<string, string> = {
  "not started": "bg-slate-700 text-slate-300", running: "bg-sky-500/25 text-sky-200", waiting: "bg-amber-500/25 text-amber-100",
  done: "bg-emerald-500/25 text-emerald-200", rejected: "bg-slate-600 text-slate-200", cancelled: "bg-slate-600 text-slate-300", failed: "bg-red-500/25 text-red-200",
};

export default function MeetingRoomPanel({ floor, onClose, onEvent, onOpenWork, onSpend }: {
  floor: number;
  onClose: () => void;
  onEvent: (e: StageEvent) => void;
  onOpenWork: (agentId: string) => void;
  onSpend: () => void;
}) {
  const [agency, setAgency] = useState<Agency | null>(null);
  const [labels, setLabels] = useState<Record<Autonomy, string> | null>(null);
  const [autonomy, setAutonomy] = useState<Autonomy>("plan");
  const [workspace, setWorkspace] = useState("");
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string; kind: string; online: boolean }[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<Autonomy | "default">("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(new Set<string>()); // assignment slots with a stream open
  const wrapping = useRef(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/agency?floor=${floor}`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't open the meeting room."); return; }
    setAgency(j.agency); setLabels(j.labels); setAutonomy(j.autonomy); setGoals(j.goals ?? []);
    setWorkspace(j.workspace ?? ""); setWorkspaces(j.workspaces ?? []);
    setCurrent((c) => c ?? (j.goals ?? []).find((g: Goal) => !["done", "cancelled", "failed"].includes(g.status))?.id ?? null);
  }, [floor]);

  useEffect(() => { load(); }, [load]);
  const goal = goals.find((g) => g.id === current) ?? null;

  const post = useCallback(async (body: object) => {
    const r = await fetch("/api/agency", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status}).`);
    return j;
  }, []);

  // Run one assignment's work order, passing its stage events to Unity.
  const startAssignment = useCallback(async (g: Goal, slot: string) => {
    if (live.current.has(slot)) return;
    live.current.add(slot);
    try {
      const r = await fetch("/api/agency", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "start", goalId: g.id, slot }) });
      if (!r.ok || !r.body) { const j = await r.json().catch(() => ({})); if (r.status !== 409) setError(j.error ?? "An assignment didn't start."); return; }
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2);
          if (!line.startsWith("data: ")) continue;
          try { const e = JSON.parse(line.slice(6)); if (e.type === "stage") onEvent(e); } catch { /* partial */ }
        }
        load();
      }
    } finally {
      live.current.delete(slot);
      load(); onSpend();
    }
  }, [load, onEvent, onSpend]);

  // Keep a goal under way moving: start whatever's ready, then ask for minutes at the end.
  useEffect(() => {
    if (!goal || goal.status !== "working" || !goal.plan) return;
    const state = (slot: string) => goal.progress.find((p) => p.slot === slot)?.status ?? "not started";
    const rounds = [...new Set(goal.plan.assignments.map((a) => a.round))].sort();
    for (const round of rounds) {
      const earlierDone = goal.plan.assignments.filter((a) => a.round < round).every((a) => ENDED.has(state(a.slot)));
      if (!earlierDone) break;
      for (const a of goal.plan.assignments.filter((x) => x.round === round)) {
        if (!a.taskId && !live.current.has(a.slot)) startAssignment(goal, a.slot);
      }
    }
    const allDone = goal.plan.assignments.every((a) => ENDED.has(state(a.slot)));
    if (allDone && !wrapping.current) {
      wrapping.current = true;
      setBusy(true);
      post({ op: "wrap", goalId: goal.id }).then(() => { load(); onSpend(); }).catch((e) => setError(e.message)).finally(() => { wrapping.current = false; setBusy(false); });
    }
  }, [goal, startAssignment, post, load, onSpend]);

  // While work waits on someone else's panel (approvals), check back now and then.
  useEffect(() => {
    if (goal?.status !== "working") return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [goal?.status, load]);

  async function submitGoal() {
    if (!text.trim()) return;
    setBusy(true); setError(null);
    // Everyone gathers round the table while the lead plans.
    agency?.roster.forEach((s) => onEvent({ type: "stage", taskId: "meeting", agentId: s.agentId, stage: "meeting", status: "running", note: "In the meeting" }));
    try {
      const j = await post({ op: "goal", floor, goal: text, choice });
      setText(""); setCurrent(j.goal.id); await load(); onSpend();
      if (j.goal.status === "failed") setError(j.goal.error ?? "Planning failed.");
    } catch (e) { setError(e instanceof Error ? e.message : "Planning failed."); }
    finally { setBusy(false); }
  }

  async function act(op: "confirm" | "cancel") {
    if (!goal) return;
    setBusy(true); setError(null);
    try { await post({ op, goalId: goal.id }); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work."); }
    finally { setBusy(false); }
  }

  async function link(ws: string) {
    setWorkspace(ws);
    try { await post({ op: "link", floor, workspace: ws }); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't link it."); }
  }

  async function saveDefault(a: Autonomy) {
    setAutonomy(a);
    try { await post({ op: "autonomy", floor, autonomy: a }); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't save."); }
  }

  const opts: Autonomy[] = ["hands-on", "plan", "go"];
  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-slate-900 text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold">Meeting room · {agency?.firm ?? "Agency"}</div>
            <div className="truncate text-xs text-slate-400">{agency ? `${agency.name} · ${agency.roster.length} agents` : "Loading…"}</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {error && <div className="rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}

          {!goal && (
            <section className="space-y-2">
              <p className="text-slate-300">Give the whole Agency a goal. The lead splits it into assignments, each agent works its part, and you get minutes at the end. To brief just one agent, tap that agent instead.</p>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} placeholder="What should the team achieve?"
                className="w-full resize-y rounded-md bg-slate-800 p-3 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500" />
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-slate-400" htmlFor="goal-autonomy">Autonomy for this goal</label>
                <select id="goal-autonomy" value={choice} onChange={(e) => setChoice(e.target.value as Autonomy | "default")} className="rounded-md bg-slate-800 px-2 py-1.5">
                  <option value="default">Default ({labels ? labels[autonomy].split(":")[0] : autonomy})</option>
                  {opts.map((o) => <option key={o} value={o}>{labels?.[o] ?? o}</option>)}
                </select>
                <button type="button" disabled={busy || !text.trim()} onClick={submitGoal} className="ml-auto rounded-md bg-sky-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">{busy ? "The lead is planning…" : "Call the meeting"}</button>
              </div>
            </section>
          )}

          {goal && (
            <section className="space-y-3">
              <div className="flex items-start gap-2">
                <p className="flex-1 whitespace-pre-wrap">{goal.goal}</p>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${TONE[goal.status === "waiting" ? "waiting" : goal.status === "working" || goal.status === "planning" || goal.status === "wrapping" ? "running" : goal.status] ?? ""}`}>
                  {goal.status === "waiting" ? "needs you" : goal.status}
                </span>
              </div>
              <div className="text-xs text-slate-400">Autonomy: {labels?.[goal.autonomy] ?? goal.autonomy}{goal.choice === "default" ? " (Agency default)" : ""}</div>
              {goal.plan?.summary && <p className="rounded-lg bg-slate-800/60 p-3"><b>The lead&apos;s plan:</b> {goal.plan.summary}</p>}
              <ol className="space-y-2">
                {goal.plan?.assignments.map((a) => {
                  const p = goal.progress.find((x) => x.slot === a.slot);
                  const st = p?.status ?? "not started";
                  return (
                    <li key={a.slot} className="rounded-lg bg-slate-800/60 p-3">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-700 px-1.5 text-xs text-slate-300">R{a.round}</span>
                        <b className="flex-1">{a.title}</b>
                        <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[st] ?? TONE.running}`}>{st === "waiting" ? "needs you" : st}{p?.stage && st === "running" ? ` · ${p.stage}` : ""}</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-slate-300">{a.brief}</p>
                      {a.why && <p className="mt-1 text-xs text-slate-500">{a.why}</p>}
                      {a.taskId && <button type="button" onClick={() => onOpenWork(a.agentId)} className="mt-1 text-xs text-sky-300 hover:underline">{st === "waiting" ? "Open their work order to answer" : "Open their work order"}</button>}
                    </li>
                  );
                })}
              </ol>
              {goal.status === "waiting" && (
                <div className="flex flex-wrap items-center justify-end gap-2 rounded-lg bg-amber-500/10 p-3">
                  <span className="mr-auto text-amber-100">Start the team on this plan?</span>
                  <button type="button" disabled={busy} onClick={() => act("cancel")} className="rounded-md bg-slate-700 px-3 py-1.5">Cancel</button>
                  <button type="button" disabled={busy} onClick={() => act("confirm")} className="rounded-md bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">Approve the plan</button>
                </div>
              )}
              {goal.status === "wrapping" && <p className="animate-pulse text-sky-300">The lead is writing the minutes…</p>}
              {goal.minutes && (
                <div>
                  <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Minutes</div>
                  <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-950/70 p-3 font-sans text-slate-200">{goal.minutes}</pre>
                </div>
              )}
              {goal.error && goal.status === "failed" && <p className="text-red-300">{goal.error}</p>}
              <div className="flex items-center gap-3 text-xs text-slate-400">
                <span>Planning and minutes: ${goal.cost.usd.toFixed(4)} (each work order shows its own cost)</span>
                {["done", "cancelled", "failed"].includes(goal.status) && (
                  <button type="button" onClick={() => setCurrent(null)} className="ml-auto rounded-md bg-slate-800 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-700">New goal</button>
                )}
              </div>
            </section>
          )}

          <section className="space-y-2 border-t border-white/10 pt-3">
            <div className="text-xs uppercase tracking-wide text-slate-400">Project folder on your PC</div>
            {workspaces.length === 0 ? (
              <p className="text-xs text-slate-400">None yet. Start the Simgentic runner on your PC (<code className="rounded bg-black/30 px-1">npm run runner</code>) with this project&apos;s folder in its config, and this Agency can read the real code and send approved work orders to Claude Code there.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <select value={workspace} onChange={(e) => link(e.target.value)} className="rounded-md bg-slate-800 px-2 py-1.5" aria-label="Project folder">
                  <option value="">Not linked</option>
                  {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}{w.online ? "" : " (runner offline)"}</option>)}
                </select>
                <span className="text-xs text-slate-400">{workspace ? "Agents can read the code and hand approved work orders to Claude Code." : "Link it so agents can read the code and send approved work to Claude Code."}</span>
              </div>
            )}
            <div className="pt-1 text-xs uppercase tracking-wide text-slate-400">Agency default autonomy</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {opts.map((o) => (
                <button key={o} type="button" onClick={() => saveDefault(o)} className={`rounded-lg p-2 text-left text-xs ${autonomy === o ? "bg-sky-500/20 ring-1 ring-sky-400/60" : "bg-slate-800/60 hover:bg-slate-800"}`}>
                  {labels?.[o] ?? o}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500">Each agent still works at its own trust rung, and anything that can&apos;t be undone always waits for your approval.</p>
            {goals.filter((g) => g.id !== current).length > 0 && (
              <details>
                <summary className="cursor-pointer text-xs text-slate-400">Earlier goals</summary>
                <ul className="mt-2 space-y-1">
                  {goals.filter((g) => g.id !== current).map((g) => (
                    <li key={g.id}><button type="button" onClick={() => setCurrent(g.id)} className="w-full truncate rounded bg-slate-800/50 px-2 py-1 text-left hover:bg-slate-800">{g.goal} · {g.status}</button></li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
