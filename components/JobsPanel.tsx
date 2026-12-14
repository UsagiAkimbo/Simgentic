"use client";

import { useCallback, useEffect, useState } from "react";

// Claude Code jobs on your PC (app/api/jobs, lib/runner.ts): what the runner is doing in a
// project folder, the result of each job, and the decision on a finished work job's branch
// (merge or discard). Opened from a project's job site, or from a work order's hand-off.

type Job = {
  id: string; kind: "explore" | "work" | "merge" | "discard"; title: string; prompt: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled"; cancelRequested?: boolean; merged?: string;
  events: { at: string; kind: string; text: string }[];
  result?: { summary: string; branch?: string; baseBranch?: string; commit?: string; files?: { path: string; added: number; removed: number }[]; costUsd?: number; turns?: number; durationMs?: number; error?: string };
  createdAt: string;
};
type Workspace = { id: string; name: string; path: string; kind: string; git: boolean; branch: string; dirty: boolean; online: boolean };

const KIND: Record<Job["kind"], string> = { explore: "Read the code", work: "Work order", merge: "Merge", discard: "Discard" };
const TONE: Record<Job["status"], string> = {
  queued: "bg-slate-600 text-slate-200", running: "bg-sky-500/25 text-sky-200", done: "bg-emerald-500/25 text-emerald-200",
  failed: "bg-red-500/25 text-red-200", cancelled: "bg-slate-600 text-slate-300",
};
const usd = (n?: number) => (n ? (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`) : "$0");

export default function JobsPanel({ workspaceId, jobId, onClose }: { workspaceId?: string; jobId?: string; onClose: () => void }) {
  const [ws, setWs] = useState<Workspace | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [open, setOpen] = useState<string | null>(jobId ?? null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async (id: string) => {
    const r = await fetch(`/api/jobs?workspace=${encodeURIComponent(id)}`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't load the jobs."); return; }
    setWs(j.workspace); setJobs(j.jobs ?? []);
  }, []);
  const loadJob = useCallback(async (id: string) => {
    const r = await fetch(`/api/jobs?job=${encodeURIComponent(id)}`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't load that job."); return; }
    setJob(j.job); if (j.workspace) setWs(j.workspace);
  }, []);

  useEffect(() => { if (workspaceId) loadList(workspaceId); }, [workspaceId, loadList]);
  useEffect(() => { if (open) loadJob(open); else setJob(null); }, [open, loadJob]);
  // Live while something is going.
  useEffect(() => {
    const live = job ? job.status === "queued" || job.status === "running" : jobs.some((j) => j.status === "queued" || j.status === "running");
    if (!live) return;
    const t = setInterval(() => { if (open) loadJob(open); if (ws?.id) loadList(ws.id); }, 2000);
    return () => clearInterval(t);
  }, [job, jobs, open, ws?.id, loadJob, loadList]);

  async function act(op: "cancel" | "merge" | "discard") {
    if (!job) return;
    setBusy(true); setError(null);
    const r = await fetch("/api/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, jobId: job.id }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setError(j.error ?? "That didn't work.");
    else if (op === "cancel") setJob(j.job);
    else setOpen(j.job.id); // follow the merge/discard job
    setBusy(false);
    if (ws?.id) loadList(ws.id);
  }

  const decided = (j: Job) => j.merged || (j.result?.summary ?? "").includes("Discarded") || (j.result?.summary ?? "").includes("Merged.");
  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-slate-900 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          {open && workspaceId && <button type="button" onClick={() => setOpen(null)} className="rounded-md px-2 py-1 text-slate-300 hover:bg-white/10">←</button>}
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold">Claude Code · {ws?.name ?? "your PC"}</div>
            {ws && (
              <div className="truncate text-xs text-slate-400">
                <span className={ws.online ? "text-emerald-300" : "text-amber-300"}>{ws.online ? "● Runner online" : "● Runner offline"}</span>
                {" · "}{ws.git ? `branch ${ws.branch}${ws.dirty ? " (uncommitted changes)" : ""}` : "not a git project"}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && <div className="rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
          {ws && !ws.online && (
            <div className="rounded-lg bg-amber-500/10 p-3 text-amber-100">
              The runner on your PC isn&apos;t running, so jobs wait in line. Start it in the Simgentic folder with <code className="rounded bg-black/30 px-1">npm run runner</code>.
            </div>
          )}
          {ws?.git && ws.dirty && (
            <p className="text-xs text-amber-200">This project has uncommitted changes. Work orders won&apos;t start until you commit or stash them, so the agents&apos; changes stay separate from yours.</p>
          )}

          {!open && (
            <ul className="space-y-2">
              {jobs.length === 0 && <li className="text-slate-400">No jobs yet. Give the foreman a work order, or link this folder to an Agency in its meeting room.</li>}
              {jobs.map((j) => (
                <li key={j.id}>
                  <button type="button" onClick={() => setOpen(j.id)} className="w-full rounded-lg bg-slate-800/60 p-3 text-left hover:bg-slate-800">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-700 px-1.5 text-xs text-slate-300">{KIND[j.kind]}</span>
                      <span className="flex-1 truncate">{j.title}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[j.status]}`}>{j.status}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      {new Date(j.createdAt).toLocaleString()} · {usd(j.result?.costUsd)}
                      {j.result?.files?.length ? ` · ${j.result.files.length} file${j.result.files.length > 1 ? "s" : ""}` : ""}
                      {j.kind === "work" && j.status === "done" && j.result?.branch && !decided(j) ? " · waiting for your review" : ""}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {open && job && (
            <section className="space-y-3">
              <div className="flex items-start gap-2">
                <div className="flex-1"><div className="text-xs text-slate-400">{KIND[job.kind]}</div><div className="font-semibold">{job.title}</div></div>
                <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[job.status]}`}>{job.cancelRequested && job.status === "running" ? "stopping" : job.status}</span>
              </div>
              {(job.kind === "work" || job.kind === "explore") && (
                <details className="rounded-lg bg-slate-800/50 p-2"><summary className="cursor-pointer text-xs text-slate-300">{job.kind === "work" ? "The work order" : "The question"}</summary><pre className="mt-2 whitespace-pre-wrap font-sans text-slate-300">{job.prompt}</pre></details>
              )}
              <ol className="max-h-56 space-y-1 overflow-y-auto rounded-lg bg-slate-950/60 p-2 font-mono text-xs">
                {job.events.map((e, i) => (
                  <li key={i} className={e.kind === "error" ? "text-red-300" : e.kind === "tool" ? "text-sky-300" : e.kind === "status" ? "text-slate-400" : "text-slate-200"}>
                    <span className="text-slate-600">{new Date(e.at).toLocaleTimeString()} </span>{e.kind === "tool" ? "▸ " : ""}{e.text}
                  </li>
                ))}
              </ol>
              {job.result && (
                <div className="space-y-2">
                  {job.result.summary && <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-800/60 p-3 font-sans">{job.result.summary}</pre>}
                  {job.result.error && <p className="text-red-300">{job.result.error}</p>}
                  {job.result.files && job.result.files.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">Changed on {job.result.branch}</div>
                      <ul className="space-y-0.5 font-mono text-xs">
                        {job.result.files.map((f) => <li key={f.path} className="flex gap-2"><span className="flex-1 truncate">{f.path}</span><span className="text-emerald-300">+{f.added}</span><span className="text-red-300">−{f.removed}</span></li>)}
                      </ul>
                    </div>
                  )}
                  <div className="text-xs text-slate-400">Cost {usd(job.result.costUsd)}{job.result.turns ? ` · ${job.result.turns} turns` : ""}{job.result.durationMs ? ` · ${(job.result.durationMs / 1000).toFixed(0)}s` : ""}</div>
                </div>
              )}
              {(job.status === "queued" || job.status === "running") && !job.cancelRequested && (
                <div className="flex justify-end"><button type="button" disabled={busy} onClick={() => act("cancel")} className="rounded-md bg-slate-700 px-3 py-1.5">Stop</button></div>
              )}
              {job.kind === "work" && job.status === "done" && job.result?.branch && !decided(job) && (
                <div className="space-y-2 rounded-lg bg-amber-500/10 p-3">
                  <p className="text-amber-100">Check the changes in your project (it&apos;s on <b>{job.result.branch}</b> now, open in Unity or your editor). Merge keeps them on <b>{job.result.baseBranch}</b>; discard throws them away. Either can&apos;t be undone from here.</p>
                  <div className="flex justify-end gap-2">
                    <button type="button" disabled={busy} onClick={() => act("discard")} className="rounded-md bg-slate-700 px-3 py-1.5">Discard</button>
                    <button type="button" disabled={busy} onClick={() => act("merge")} className="rounded-md bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">Merge</button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
