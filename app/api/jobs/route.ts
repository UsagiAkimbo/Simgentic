import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { ENDED, createJob, jobView, listJobs, loadJob, loadWorkspaces, online, runnerConfigured, saveJob } from "@/lib/runner";

// Claude Code jobs on the owner's PC (lib/runner.ts), for the signed-in household member.
//   GET  ?workspaces=1          → { configured, workspaces: [...with online] }
//   GET  ?workspace=<id>        → { workspace, jobs }
//   GET  ?job=<id>              → { job }
//   POST { op: "cancel", jobId }
//   POST { op: "merge" | "discard", jobId }   a finished work job's branch: the owner's call

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function who(req: NextRequest) {
  return memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
}

export async function GET(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const all = await loadWorkspaces();
  if (q.get("workspaces")) {
    return NextResponse.json({ configured: runnerConfigured(), workspaces: Object.values(all).map((w) => ({ ...w, online: online(w) })) });
  }
  if (q.get("job")) {
    const j = await loadJob(q.get("job")!);
    if (!j || j.member !== member.id) return NextResponse.json({ error: "No such job." }, { status: 404 });
    return NextResponse.json({ job: jobView(j), workspace: all[j.workspaceId] ? { ...all[j.workspaceId], online: online(all[j.workspaceId]) } : null });
  }
  const id = q.get("workspace") ?? "";
  const w = all[id];
  if (!w) return NextResponse.json({ error: "Unknown project folder." }, { status: 404 });
  const jobs = (await listJobs({ member: member.id, workspaceId: id }, 40)).map(jobView);
  return NextResponse.json({ workspace: { ...w, online: online(w) }, jobs });
}

export async function POST(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const j = await loadJob(String(body.jobId ?? ""));
  if (!j || j.member !== member.id) return NextResponse.json({ error: "No such job." }, { status: 404 });

  if (body.op === "cancel") {
    if (ENDED.includes(j.status)) return NextResponse.json({ job: jobView(j) });
    if (j.status === "queued") {
      j.status = "cancelled";
      j.events.push({ at: new Date().toISOString(), kind: "status", text: "Cancelled before it started." });
    } else {
      j.cancelRequested = true;
      j.events.push({ at: new Date().toISOString(), kind: "status", text: "Asked the runner to stop." });
    }
    await saveJob(j);
    return NextResponse.json({ job: jobView(j) });
  }

  if (body.op === "merge" || body.op === "discard") {
    if (j.kind !== "work" || j.status !== "done" || !j.result?.branch) return NextResponse.json({ error: "Only a finished work job's branch can be merged or discarded." }, { status: 409 });
    if ((j as { merged?: string }).merged) return NextResponse.json({ error: "Already merged." }, { status: 409 });
    const pending = (await listJobs({ member: member.id, workspaceId: j.workspaceId, status: ["queued", "running"] }, 50))
      .find((x) => (x.kind === "merge" || x.kind === "discard") && x.source?.jobId === j.id);
    if (pending) return NextResponse.json({ error: "Already on its way." }, { status: 409 });
    const m = await createJob({
      kind: body.op, member: member.id, workspaceId: j.workspaceId,
      title: `${body.op === "merge" ? "Merge" : "Discard"} ${j.result.branch}`,
      prompt: JSON.stringify({ branch: j.result.branch, base: j.result.baseBranch ?? "" }),
      source: { jobId: j.id, agentId: j.source?.agentId },
    });
    return NextResponse.json({ job: jobView(m) });
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
