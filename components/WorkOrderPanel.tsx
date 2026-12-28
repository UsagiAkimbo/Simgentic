"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDemo } from "@/lib/demo/context";
import { JOBS } from "@/lib/demo/content";

// Work orders: the agent pipeline (app/api/work, lib/pipeline) for one agent, opened from the
// Sims HUD ("Assign a brief…", "Send a work order…", "Promote…"). Three tabs:
//   Work order  write a brief, watch the stages, answer when the agent needs you
//   History     earlier work orders, reopenable
//   Trust       the trust ladder with the agent's evidence; promote or demote
// Every stage event is passed to onEvent so the page can move the agent's Sim in Unity.

export type WorkTab = "order" | "history" | "trust" | "memory";
type Stage = "brief" | "restate" | "premise" | "build" | "verify" | "approve" | "done";
type CheckResult = { check: string; pass: boolean; reason: string };
type Attempt = { output: string; checks: CheckResult[]; pass: boolean; notes: string; at: string };
type Action = { id: string; tool: string; summary: string; input: Record<string, unknown>; state: "pending" | "approved" | "rejected"; note?: string };
type Task = {
  id: string; agentId: string; agentName: string; brief: string; path: "light" | "full"; stage: Stage;
  status: "running" | "waiting" | "done" | "rejected" | "cancelled" | "failed";
  waitingFor?: "confirm" | "premise" | "approve" | "review-failed";
  restatement?: { goal: string; assumptions: string[]; outcome: string };
  premise?: { verdict: string; issue: string; suggestion: string };
  attempts: Attempt[]; actions: Action[]; rung: number;
  events: { at: string; stage: Stage; note: string; ms?: number }[];
  cost: { usd: number; inputTokens: number; outputTokens: number; searches: number };
  stageMs: Partial<Record<Stage, number>>; error?: string; createdAt: string;
};
type Tool = { name: string; label: string; door: "two-way" | "one-way" };
type Agent = { id: string; name: string; title: string; specialty: string; model: string; checks: string[]; tools: Tool[]; judge: { provider: string; model: string }; path: string };
type Record_ = { rung: number; tasks: number; done: number; firstTryPasses: number; checksRun: number; checksPassed: number; spendUsd: number };
export type StageEvent = { type: "stage"; taskId: string; agentId: string; stage: Stage | "meeting" | "sleep" | "play" | "huddle"; status: string; note: string; waitingFor?: string; pass?: boolean; quiet?: boolean };

const STAGES: { id: Stage; label: string }[] = [
  { id: "brief", label: "Brief" }, { id: "restate", label: "Restate" }, { id: "premise", label: "Premise" },
  { id: "build", label: "Build" }, { id: "verify", label: "Review" }, { id: "approve", label: "Approve" }, { id: "done", label: "Done" },
];
const LIGHT: Stage[] = ["brief", "build", "done"];
const RUNGS = [
  { n: 1, name: "Shadow", text: "Nothing is final until you accept it." },
  { n: 2, name: "Skill + check", text: "Reversible work that passes every check finishes on its own." },
  { n: 3, name: "Automated", text: "Works like rung 2 for now." },
];
const STATUS_TONE: Record<Task["status"], string> = {
  running: "bg-sky-500/20 text-sky-200", waiting: "bg-amber-500/20 text-amber-200", done: "bg-emerald-500/20 text-emerald-200",
  rejected: "bg-slate-500/30 text-slate-200", cancelled: "bg-slate-500/30 text-slate-300", failed: "bg-red-500/20 text-red-200",
};
type Lesson = { id: string; text: string; source: string; check?: string; state: "pending" | "applied" | "rejected"; reviewer?: { pass: boolean; reason: string }; createdAt: string };
type Growth = {
  notes: string[]; lessons: Lesson[]; teammates: Record<string, { name: string; notes: string; updatedAt: string }>;
  skills: Record<string, { tries: number; passes: number }>; log: { at: string; activity: string; summary: string; usd: number }[];
};
type GrowthView = { growth: Growth; needs?: { energy: number; memory: number; practice: number; teamwork: number | null }; backlog: number; rung: number };
const ACT: Record<string, string> = { sleep: "Slept", play: "Practised", huddle: "Huddled" };

const usd = (n: number) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const secs = (ms?: number) => (ms ? `${(ms / 1000).toFixed(1)}s` : "");

async function sse(body: object, onEvent: (e: { type: string; [k: string]: unknown }) => void): Promise<string | null> {
  const r = await fetch("/api/work", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({}));
    return j.error ?? `Request failed (${r.status}).`;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let error: string | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      if (!line.startsWith("data: ")) continue;
      try {
        const e = JSON.parse(line.slice(6));
        if (e.type === "error") error = e.error;
        onEvent(e);
      } catch { /* partial */ }
    }
  }
  return error;
}

export default function WorkOrderPanel({ agentId, tab: initialTab, job, onClose, onEvent, onSpend }: {
  agentId: string; tab: WorkTab; /** Demo: start this sample brief right away. */ job?: string; onClose: () => void; onEvent: (e: StageEvent) => void; onSpend: () => void;
}) {
  const [tab, setTab] = useState<WorkTab>(initialTab);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [record, setRecord] = useState<Record_ | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [task, setTask] = useState<Task | null>(null);
  const [live, setLive] = useState<string>("");
  const [brief, setBrief] = useState("");
  const [note, setNote] = useState("");
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const [growth, setGrowth] = useState<GrowthView | null>(null);
  const loadGrowth = useCallback(async () => {
    const r = await fetch(`/api/growth?agent=${encodeURIComponent(agentId)}`, { cache: "no-store" });
    if (r.ok) setGrowth(await r.json());
  }, [agentId]);
  useEffect(() => { if (tab === "memory") loadGrowth(); }, [tab, loadGrowth]);
  async function growthOp(body: object) {
    const r = await fetch("/api/growth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: agentId, ...body }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setError(j.error ?? "That didn't work."); else setGrowth((g) => g && { ...g, growth: j.growth });
  }

  const load = useCallback(async () => {
    const r = await fetch(`/api/work?agent=${encodeURIComponent(agentId)}`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't reach the agent."); return; }
    setAgent(j.agent); setRecord(j.record); setTasks(j.tasks ?? []);
    // Reopen work that's waiting for you.
    setTask((cur) => cur ?? (j.tasks ?? []).find((t: Task) => t.status === "waiting" || t.status === "running") ?? null);
  }, [agentId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [task, live]);
  useEffect(() => {
    if (task?.waitingFor === "approve") setPick(new Set(task.actions.filter((a) => a.state === "pending").map((a) => a.id)));
  }, [task?.waitingFor, task?.actions]);

  async function go(body: object) {
    setBusy(true); setError(null);
    try {
      const err = await sse(body, (e) => {
        if (e.type === "task") setTask(e.task as Task);
        else if (e.type === "stage") {
          const s = e as unknown as StageEvent;
          setLive(s.note);
          onEvent(s);
          setTask((cur) => (cur && cur.id === s.taskId ? { ...cur, stage: s.stage as Stage, status: s.status as Task["status"], waitingFor: s.waitingFor as Task["waitingFor"] } : cur));
        }
      });
      if (err) setError(err);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The connection dropped. Reopen the work order and choose Resume.");
    } finally {
      setBusy(false); setLive(""); setNote("");
      load(); onSpend();
    }
  }

  const demo = useDemo();
  const started = useRef(false);
  const start = (text: string) => { setTask(null); go({ op: "create", agent: agentId, brief: text }); };
  useEffect(() => {
    if (!job || started.current) return;
    started.current = true;
    start(job);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the panel opens with a job
  }, [job]);
  const create = () => { if (brief.trim()) { setTask(null); go({ op: "create", agent: agentId, brief }); setBrief(""); } };
  const decide = (action: string, extra: object = {}) => task && go({ op: "decide", taskId: task.id, action, ...extra });

  async function setRung(rung: number) {
    setBusy(true); setError(null);
    const r = await fetch("/api/work", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "rung", agent: agentId, rung }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setError(j.error ?? "Couldn't change the rung."); else setRecord(j.record);
    setBusy(false);
  }

  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); setTimeout(() => setCopied(null), 1500); } catch { /* blocked */ }
  };

  const last = task?.attempts.at(-1);
  const rung = record?.rung ?? 2;
  const passRate = record && record.checksRun ? Math.round((100 * record.checksPassed) / record.checksRun) : null;
  const firstTry = record && record.done ? Math.round((100 * record.firstTryPasses) / record.done) : null;
  const oneWay = agent?.tools.filter((t) => t.door === "one-way") ?? [];

  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-slate-900 text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold">{agent?.name ?? "Agent"}</div>
            <div className="truncate text-xs text-slate-400">{agent ? `${agent.specialty} · rung ${rung}: ${RUNGS[rung - 1]?.name}` : "Loading…"}</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </header>
        <nav className="flex gap-1 border-b border-white/10 px-3 pt-2 text-sm">
          {(["order", "history", "trust", "memory"] as WorkTab[]).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={`rounded-t-md px-3 py-1.5 ${tab === t ? "bg-slate-800 font-semibold text-white" : "text-slate-400 hover:text-slate-200"}`}>
              {t === "order" ? "Work order" : t === "history" ? `History${tasks.length ? ` (${tasks.length})` : ""}` : t === "trust" ? "Trust" : "Memory"}
            </button>
          ))}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm">
          {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}

          {tab === "order" && (
            <>
              {!task && demo && (
                <div className="space-y-2">
                  <p className="text-slate-300">Pick a sample job. The agent says what it understood, builds it, and a separate reviewer checks it before you see it.</p>
                  {JOBS.filter((j) => `kind:${j.agent}` === agentId).map((j) => (
                    <button key={j.id} type="button" disabled={busy} onClick={() => start(j.brief)} className="w-full rounded-lg bg-slate-800 p-3 text-left hover:bg-slate-700 disabled:opacity-40">
                      <b className="block">{j.title}</b><span className="text-slate-300">{j.brief}</span>
                    </button>
                  ))}
                </div>
              )}
              {!task && !demo && (
                <div className="space-y-2">
                  <p className="text-slate-300">Write a brief. Aim for the outcome you want, not just the task. Full work gets restated for you to confirm, checked for a flawed premise, built, and graded by an independent reviewer.</p>
                  <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} maxLength={4000} placeholder="What should this agent get done?"
                    className="w-full resize-y rounded-md bg-slate-800 p-3 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500" />
                  <div className="flex justify-end">
                    <button type="button" disabled={busy || !brief.trim()} onClick={create} className="rounded-md bg-sky-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">Send work order</button>
                  </div>
                </div>
              )}

              {task && (
                <div className="space-y-3">
                  <div className="flex items-start gap-2">
                    <p className="flex-1 whitespace-pre-wrap text-slate-300">{task.brief}</p>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${STATUS_TONE[task.status]}`}>{task.status === "waiting" ? "needs you" : task.status}</span>
                  </div>

                  <ol className="flex flex-wrap items-center gap-1 text-xs">
                    {STAGES.filter((s) => task.path === "full" || LIGHT.includes(s.id)).map((s, i, arr) => {
                      const cur = STAGES.findIndex((x) => x.id === task.stage), me = STAGES.findIndex((x) => x.id === s.id);
                      const tone = task.status === "done" || me < cur ? "bg-emerald-500/25 text-emerald-200" : me === cur ? (task.status === "waiting" ? "bg-amber-500/30 text-amber-100" : task.status === "failed" ? "bg-red-500/30 text-red-100" : "bg-sky-500/30 text-sky-100") : "bg-slate-800 text-slate-500";
                      return (
                        <li key={s.id} className="flex items-center gap-1">
                          <span className={`rounded-full px-2 py-0.5 ${tone}`} title={secs(task.stageMs[s.id])}>{s.label}</span>
                          {i < arr.length - 1 && <span className="text-slate-600">›</span>}
                        </li>
                      );
                    })}
                    {task.path === "light" && <li className="ml-1 text-slate-500">(quick ask)</li>}
                  </ol>
                  {busy && live && <div className="animate-pulse text-sky-300">{live}</div>}

                  {task.waitingFor === "confirm" && task.restatement && (
                    <section className="space-y-2 rounded-lg bg-slate-800/70 p-3">
                      <div className="text-xs uppercase tracking-wide text-amber-300">Did I get this right?</div>
                      <p>{task.restatement.goal}</p>
                      {task.restatement.outcome && <p className="text-slate-300"><b>Real outcome:</b> {task.restatement.outcome}</p>}
                      {task.restatement.assumptions.length > 0 && (
                        <div><b>My assumptions:</b><ul className="ml-5 list-disc text-slate-300">{task.restatement.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul></div>
                      )}
                      {!demo && <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Or correct me…" className="w-full rounded-md bg-slate-900 p-2 focus:outline-none focus:ring-2 focus:ring-sky-500" />}
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" disabled={busy} onClick={() => decide("cancel")} className="rounded-md px-3 py-1.5 text-slate-400 hover:text-white">Cancel</button>
                        {!demo && <button type="button" disabled={busy || !note.trim()} onClick={() => decide("correct", { text: note })} className="rounded-md bg-slate-700 px-3 py-1.5 disabled:opacity-40">Send correction</button>}
                        <button type="button" disabled={busy} onClick={() => decide("confirm")} className="rounded-md bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">That&apos;s right, go</button>
                      </div>
                    </section>
                  )}

                  {task.waitingFor === "premise" && task.premise && (
                    <section className="space-y-2 rounded-lg bg-slate-800/70 p-3">
                      <div className="text-xs uppercase tracking-wide text-amber-300">Problem with the premise</div>
                      <p>{task.premise.issue}</p>
                      {task.premise.suggestion && <p className="text-slate-300"><b>Suggestion:</b> {task.premise.suggestion}</p>}
                      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Revise the brief…" className="w-full rounded-md bg-slate-900 p-2 focus:outline-none focus:ring-2 focus:ring-sky-500" />
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" disabled={busy} onClick={() => decide("cancel")} className="rounded-md px-3 py-1.5 text-slate-400 hover:text-white">Cancel</button>
                        <button type="button" disabled={busy} onClick={() => decide("proceed")} className="rounded-md bg-slate-700 px-3 py-1.5">Build it anyway</button>
                        <button type="button" disabled={busy || !note.trim()} onClick={() => decide("revise", { text: note })} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">Revise brief</button>
                      </div>
                    </section>
                  )}

                  {last && (task.status !== "running" || !busy) && (
                    <section className="space-y-2">
                      <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
                        <span>Result{task.attempts.length > 1 ? ` · draft ${task.attempts.length}` : ""}</span>
                        <button type="button" onClick={() => copy("out", last.output)} className="ml-auto rounded px-2 py-0.5 normal-case text-sky-300 hover:bg-white/10">{copied === "out" ? "Copied" : "Copy"}</button>
                      </div>
                      <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-950/70 p-3 font-sans text-slate-200">{last.output || "(empty)"}</pre>
                      {last.checks.length > 0 && (
                        <details open={!last.pass || task.waitingFor === "review-failed"} className="rounded-lg bg-slate-800/50 p-2">
                          <summary className="cursor-pointer text-xs text-slate-300">Review: {last.checks.filter((c) => c.pass).length}/{last.checks.length} checks passed ({agent?.judge.model})</summary>
                          <ul className="mt-2 space-y-1">
                            {last.checks.map((c, i) => (
                              <li key={i} className="flex gap-2"><span className={c.pass ? "text-emerald-400" : "text-red-400"}>{c.pass ? "✓" : "✗"}</span><span><span className="text-slate-200">{c.check}</span>{c.reason && <span className="block text-xs text-slate-400">{c.reason}</span>}</span></li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </section>
                  )}

                  {task.waitingFor === "review-failed" && (
                    <section className="space-y-2 rounded-lg bg-slate-800/70 p-3">
                      <div className="text-xs uppercase tracking-wide text-amber-300">Didn&apos;t pass review after {task.attempts.length} drafts</div>
                      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Notes for another try (optional)…" className="w-full rounded-md bg-slate-900 p-2 focus:outline-none focus:ring-2 focus:ring-sky-500" />
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" disabled={busy} onClick={() => decide("cancel")} className="rounded-md px-3 py-1.5 text-slate-400 hover:text-white">Cancel</button>
                        <button type="button" disabled={busy} onClick={() => decide("accept")} className="rounded-md bg-slate-700 px-3 py-1.5">Accept anyway</button>
                        <button type="button" disabled={busy} onClick={() => decide("retry", { text: note })} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950">Send it back</button>
                      </div>
                    </section>
                  )}

                  {task.actions.length > 0 && (
                    <section className="space-y-2">
                      <div className="text-xs uppercase tracking-wide text-slate-400">One-way actions</div>
                      {task.actions.map((a) => {
                        const content = String(a.input.body ?? a.input.work_order ?? "");
                        return (
                          <div key={a.id} className="rounded-lg bg-slate-800/60 p-3">
                            <label className="flex items-start gap-2">
                              {a.state === "pending" && task.waitingFor === "approve" && (
                                <input type="checkbox" className="mt-1" checked={pick.has(a.id)} onChange={(e) => setPick((s) => { const n = new Set(s); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })} />
                              )}
                              <span className="flex-1 font-semibold">{a.summary}</span>
                              <span className={`rounded-full px-2 py-0.5 text-xs ${a.state === "approved" ? "bg-emerald-500/20 text-emerald-200" : a.state === "rejected" ? "bg-slate-600/40 text-slate-300" : "bg-amber-500/20 text-amber-200"}`}>{a.state}</span>
                            </label>
                            {content && <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-slate-300">{content}</pre>}
                            {a.note && <p className="mt-1 text-xs text-slate-400">{a.note}</p>}
                            {a.state === "approved" && content && <button type="button" onClick={() => copy(a.id, content)} className="mt-1 text-xs text-sky-300 hover:underline">{copied === a.id ? "Copied" : "Copy to send it yourself"}</button>}
                          </div>
                        );
                      })}
                    </section>
                  )}

                  {task.waitingFor === "approve" && (
                    <div className="flex flex-wrap items-center justify-end gap-2 rounded-lg bg-amber-500/10 p-3">
                      <span className="mr-auto text-amber-200">{task.actions.some((a) => a.state === "pending") ? "These can't be taken back. Approve?" : "Shadow rung: accept this draft?"}</span>
                      <button type="button" disabled={busy} onClick={() => decide("reject")} className="rounded-md bg-slate-700 px-3 py-1.5">Reject</button>
                      <button type="button" disabled={busy} onClick={() => decide("approve", { ids: [...pick] })} className="rounded-md bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">{task.actions.some((a) => a.state === "pending") ? `Approve${pick.size ? ` (${pick.size})` : ""}` : "Accept"}</button>
                    </div>
                  )}

                  {(task.status === "failed" || (task.status === "running" && !busy)) && (
                    <div className="flex items-center gap-2 rounded-lg bg-red-500/10 p-3">
                      <span className="flex-1 text-red-200">{task.error ?? "This work order stopped partway."}</span>
                      <button type="button" disabled={busy} onClick={() => decide("resume")} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950">Resume</button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                    {(!demo || task.cost.usd > 0) && <span>{demo ? "Sample cost" : "Cost"} {usd(task.cost.usd)}</span>}
                    {!demo && <span>{task.cost.inputTokens.toLocaleString()} in / {task.cost.outputTokens.toLocaleString()} out{task.cost.searches ? ` · ${task.cost.searches} searches` : ""}</span>}
                    <span>{secs(Object.values(task.stageMs).reduce((a, b) => a + (b ?? 0), 0))}</span>
                    {!busy && task.status !== "waiting" && task.status !== "running" && (
                      <button type="button" onClick={() => setTask(null)} className="ml-auto rounded-md bg-slate-800 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-700">{demo ? "Try another job" : "New work order"}</button>
                    )}
                  </div>
                </div>
              )}
              <div ref={bottom} />
            </>
          )}

          {tab === "history" && (
            <ul className="space-y-2">
              {tasks.length === 0 && <li className="text-slate-400">No work orders yet.</li>}
              {tasks.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => { setTask(t); setTab("order"); }} className="w-full rounded-lg bg-slate-800/60 p-3 text-left hover:bg-slate-800">
                    <div className="flex items-center gap-2">
                      <span className="flex-1 truncate">{t.brief}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_TONE[t.status]}`}>{t.status === "waiting" ? "needs you" : t.status}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-400">{new Date(t.createdAt).toLocaleString()} · {t.path === "light" ? "quick ask" : "full"} · {usd(t.cost.usd)}{t.attempts.length ? ` · ${t.attempts.at(-1)!.checks.filter((c) => c.pass).length}/${t.attempts.at(-1)!.checks.length} checks` : ""}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {tab === "memory" && (
            <div className="space-y-4">
              {!growth && <p className="text-slate-400">Loading…</p>}
              {growth && (
                <>
                  {growth.needs && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {([["Energy", growth.needs.energy], ["Memory", growth.needs.memory], ["Practice", growth.needs.practice], ["Teamwork", growth.needs.teamwork]] as [string, number | null][])
                        .filter(([, v]) => v !== null).map(([k, v]) => (
                          <div key={k} className="rounded-lg bg-slate-800/60 p-2">
                            <div className="text-xs text-slate-400">{k}</div>
                            <div className="mt-1 h-2 rounded-full bg-slate-700"><div className={`h-2 rounded-full ${v! < 0.25 ? "bg-red-400" : v! < 0.5 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: `${Math.round(v! * 100)}%` }} /></div>
                          </div>
                        ))}
                    </div>
                  )}
                  <section>
                    <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Lessons {rung <= 1 ? "(rung 1: each waits for you)" : "(screened by a reviewer, then applied)"}</div>
                    {growth.growth.lessons.length === 0 && <p className="text-slate-400">None yet. Lessons come from sleeping on work and from practice.</p>}
                    <ul className="space-y-2">
                      {[...growth.growth.lessons].reverse().map((l) => (
                        <li key={l.id} className={`rounded-lg p-2 ${l.state === "rejected" ? "bg-slate-800/30 text-slate-500" : "bg-slate-800/60"}`}>
                          <div className="flex items-start gap-2">
                            <span className="flex-1">{l.text}</span>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${l.state === "applied" ? "bg-emerald-500/20 text-emerald-200" : l.state === "pending" ? "bg-amber-500/20 text-amber-100" : "bg-slate-700 text-slate-400"}`}>{l.state}</span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                            <span>From {l.source === "play" ? "practice" : l.source}{l.check ? ` · ${l.check}` : ""}</span>
                            {l.reviewer && <span>· Reviewer: {l.reviewer.reason}</span>}
                            <span className="ml-auto flex gap-2">
                              {l.state === "pending" && <><button type="button" onClick={() => growthOp({ op: "lesson", id: l.id, action: "approve" })} className="text-emerald-300 hover:underline">Approve</button><button type="button" onClick={() => growthOp({ op: "lesson", id: l.id, action: "reject" })} className="text-slate-300 hover:underline">Reject</button></>}
                              <button type="button" onClick={() => growthOp({ op: "lesson", id: l.id, action: "delete" })} className="text-red-300 hover:underline">Delete</button>
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section>
                    <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Notes about you and your work</div>
                    {growth.growth.notes.length === 0 && <p className="text-slate-400">None yet. They come from sleeping on finished work.</p>}
                    <ul className="space-y-1">
                      {growth.growth.notes.map((n, i) => (
                        <li key={i} className="flex items-start gap-2 rounded bg-slate-800/50 px-2 py-1"><span className="flex-1">{n}</span><button type="button" onClick={() => growthOp({ op: "note", index: i })} className="text-xs text-slate-400 hover:text-red-300" title="Forget this">Forget</button></li>
                      ))}
                    </ul>
                  </section>
                  {Object.keys(growth.growth.teammates).length > 0 && (
                    <section>
                      <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Working agreements</div>
                      <ul className="space-y-1">{Object.entries(growth.growth.teammates).map(([id, t]) => <li key={id} className="rounded bg-slate-800/50 px-2 py-1"><b>{t.name}:</b> {t.notes}</li>)}</ul>
                    </section>
                  )}
                  {Object.keys(growth.growth.skills).length > 0 && (
                    <section>
                      <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Skills (practice and reviews)</div>
                      <ul className="space-y-1 text-xs">{Object.entries(growth.growth.skills).map(([k, v]) => <li key={k} className="flex gap-2"><span className="flex-1 text-slate-300">{k}</span><span className="text-slate-400">{v.passes}/{v.tries}</span></li>)}</ul>
                    </section>
                  )}
                  {growth.growth.log.length > 0 && (
                    <section>
                      <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Recent activity</div>
                      <ul className="space-y-1 text-xs text-slate-300">{[...growth.growth.log].reverse().slice(0, 10).map((e, i) => <li key={i}>{new Date(e.at).toLocaleString()} · {ACT[e.activity] ?? e.activity}: {e.summary}{e.usd ? ` (${usd(e.usd)})` : ""}</li>)}</ul>
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "trust" && agent && record && (
            <div className="space-y-3">
              <ol className="space-y-2">
                {/* Rung 3 does nothing extra until schedules exist, so it isn't offered. */}
                {RUNGS.filter((r) => r.n < 3 || rung === 3).map((r) => (
                  <li key={r.n} className={`rounded-lg p-3 ${r.n === rung ? "bg-sky-500/15 ring-1 ring-sky-400/50" : "bg-slate-800/50"}`}>
                    <div className="flex items-center gap-2">
                      <b>Rung {r.n}: {r.name}</b>
                      {r.n === rung ? <span className="ml-auto text-xs text-sky-300">current</span> : (
                        <button type="button" disabled={busy} onClick={() => setRung(r.n)} className="ml-auto rounded-md bg-slate-700 px-2 py-1 text-xs hover:bg-slate-600">{r.n > rung ? "Promote" : "Demote"}</button>
                      )}
                    </div>
                    <p className="text-slate-300">{r.text}</p>
                  </li>
                ))}
              </ol>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ["Work orders", String(record.tasks)], ["Finished", String(record.done)],
                  ["Passed first try", firstTry === null ? "—" : `${firstTry}%`], ["Checks passed", passRate === null ? "—" : `${passRate}%`],
                ].map(([k, v]) => <div key={k} className="rounded-lg bg-slate-800/60 p-2"><div className="text-xs text-slate-400">{k}</div><div className="text-lg font-semibold">{v}</div></div>)}
              </div>
              <p className="text-xs text-slate-400">Spent {usd(record.spendUsd)} in all. Promotion is your call; the numbers above are the evidence.</p>
              {oneWay.length > 0 && <p className="text-xs text-amber-200">One-way doors always ask, at every rung: {oneWay.map((t) => t.label.toLowerCase()).join(", ")}.</p>}
              <details className="rounded-lg bg-slate-800/50 p-2">
                <summary className="cursor-pointer text-xs text-slate-300">Checks every result is graded on</summary>
                <ul className="ml-5 mt-2 list-disc text-slate-300">{agent.checks.map((c, i) => <li key={i}>{c}</li>)}</ul>
              </details>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
