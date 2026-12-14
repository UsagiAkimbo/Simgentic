import { NextRequest, NextResponse } from "next/server";
import { ENDED, claimNext, heartbeat, loadJob, runnerAuthorized, saveJob } from "@/lib/runner";
import { onJobEnded } from "@/lib/runnerHooks";

// The local runner's side of lib/runner.ts. Every call carries Authorization: Bearer RUNNER_TOKEN.
//   POST { op: "heartbeat", workspaces: [...] }   → { job: <next job> | null, cancel: [job ids] }
//   POST { op: "event", jobId, kind, text }       progress lines (shown live in the panel)
//   POST { op: "finish", jobId, status, result }  the outcome

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!runnerAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Runner not authorized. Check RUNNER_TOKEN on both sides." }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));

  if (body.op === "heartbeat") {
    const list = Array.isArray(body.workspaces) ? body.workspaces : [];
    const all = await heartbeat(list);
    const ids = list.map((w: { id?: string }) => w.id).filter((id: unknown): id is string => typeof id === "string" && id in all);
    // Jobs the runner is running that the owner asked to stop.
    const running: string[] = Array.isArray(body.running) ? body.running.map(String).slice(0, 20) : [];
    const cancel: string[] = [];
    for (const id of running) {
      const j = await loadJob(id);
      if (j?.cancelRequested) cancel.push(id);
    }
    const job = body.idle === false ? null : await claimNext(ids);
    return NextResponse.json({ job, cancel });
  }

  const job = await loadJob(String(body.jobId ?? ""));
  if (!job) return NextResponse.json({ error: "No such job." }, { status: 404 });

  if (body.op === "event") {
    if (ENDED.includes(job.status)) return NextResponse.json({ ok: true });
    const kind = ["status", "text", "tool", "error"].includes(body.kind) ? body.kind : "text";
    job.events.push({ at: new Date().toISOString(), kind, text: String(body.text ?? "").slice(0, 2000) });
    await saveJob(job);
    return NextResponse.json({ ok: true, cancel: !!job.cancelRequested });
  }

  if (body.op === "finish") {
    if (ENDED.includes(job.status)) return NextResponse.json({ ok: true });
    const status = ["done", "failed", "cancelled"].includes(body.status) ? body.status : "failed";
    const r = body.result ?? {};
    job.status = status;
    job.result = {
      summary: String(r.summary ?? "").slice(0, 20000),
      branch: r.branch ? String(r.branch).slice(0, 120) : undefined,
      baseBranch: r.baseBranch ? String(r.baseBranch).slice(0, 120) : undefined,
      commit: r.commit ? String(r.commit).slice(0, 64) : undefined,
      files: Array.isArray(r.files) ? r.files.slice(0, 200).map((f: { path?: string; added?: number; removed?: number }) => ({ path: String(f.path ?? "").slice(0, 300), added: Number(f.added) || 0, removed: Number(f.removed) || 0 })) : undefined,
      costUsd: Number(r.costUsd) || 0,
      turns: Number(r.turns) || 0,
      durationMs: Number(r.durationMs) || 0,
      error: r.error ? String(r.error).slice(0, 2000) : undefined,
    };
    job.events.push({ at: new Date().toISOString(), kind: "status", text: status === "done" ? "Finished." : status === "cancelled" ? "Stopped." : `Failed: ${job.result.error ?? ""}` });
    await saveJob(job);
    await onJobEnded(job).catch(() => {});
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
