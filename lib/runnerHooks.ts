// What happens when a runner job ends: the result goes back to whatever asked for it, and its
// cost is charged to the agent (so it shows in the funds bar and the agent's record).

import { Job, loadJob, saveJob } from "./runner";
import { chargeAgent, loadTask, saveTask } from "./pipeline/store";

export async function onJobEnded(job: Job) {
  const cost = job.result?.costUsd ?? 0;
  const agentId = job.source?.agentId ?? `site:ws:${job.workspaceId}`;
  if (cost > 0) await chargeAgent(job.member, agentId, 2, cost);

  // A work order's approved hand-off: note the outcome on the action.
  if (job.source?.taskId && job.source.actionId) {
    const t = await loadTask(job.member, job.source.taskId);
    const a = t?.actions.find((x) => x.id === job.source!.actionId);
    if (t && a) {
      const files = job.result?.files?.length ?? 0;
      a.note = job.status === "done"
        ? `Claude Code finished on your PC${job.result?.branch ? ` on branch ${job.result.branch}` : ""}: ${files} file${files === 1 ? "" : "s"} changed. Review it in the job, then merge or discard.`
        : `Claude Code ${job.status === "cancelled" ? "was stopped" : "failed"}: ${job.result?.error ?? ""}`.trim();
      await saveTask(t);
    }
  }

  // A discard job: note it on the work job it threw away.
  if (job.kind === "discard" && job.source?.jobId && job.status === "done") {
    const w = await loadJob(job.source.jobId);
    if (w?.result) { w.result.summary += "\n\nDiscarded."; await saveJob(w); }
  }

  // A merge job: mark the work job it merged.
  if (job.kind === "merge" && job.source?.jobId && job.status === "done") {
    const w = await loadJob(job.source.jobId);
    if (w?.result) { w.result.summary += "\n\nMerged."; (w as Job & { merged?: string }).merged = new Date().toISOString(); await saveJob(w); }
  }
}
