// The local runner (runner/simgentic-runner.mjs) gives agents hands and eyes on the owner's own
// machine. It runs Claude Code (the Claude Agent SDK) in project folders the owner listed in
// its config, and talks to this server only by calling out to /api/runner, so it works whether
// the site runs locally or online and nothing has to reach into the owner's PC.
//
// Workspaces  folders the runner serves; each shows up as a job site in the construction
//             district (site:ws:<id>) and can be linked to an Agency.
// Jobs        explore  read-only: answer a question about the code (an agent's "eyes")
//             work     make changes, on a branch the owner reviews (an approved work order)
//             merge    merge a finished work job's branch (the owner's one-way decision)
//             discard  delete a finished work job's branch instead
//
//   .data/runner/workspaces.json  { <id>: Workspace }
//   .data/runner/jobs/<id>.json   Job

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type Workspace = {
  id: string;
  name: string;
  path: string;
  kind: string;          // "unity" | "node" | "other": what the runner detected
  git: boolean;
  branch: string;
  dirty: boolean;
  lastSeen: string;      // the runner's last heartbeat for this workspace
};

export type JobKind = "explore" | "work" | "merge" | "discard";
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type JobEvent = { at: string; kind: "status" | "text" | "tool" | "error"; text: string };
export type Job = {
  id: string;
  kind: JobKind;
  member: string;
  workspaceId: string;
  title: string;
  prompt: string;
  /** What asked for it: a work order's approved action, or an agent's explore tool. */
  source?: { agentId?: string; taskId?: string; actionId?: string; jobId?: string };
  budgetUsd: number;
  status: JobStatus;
  cancelRequested?: boolean;
  events: JobEvent[];
  result?: {
    summary: string;
    branch?: string;
    commit?: string;
    baseBranch?: string;
    files?: { path: string; added: number; removed: number }[];
    costUsd?: number;
    turns?: number;
    durationMs?: number;
    error?: string;
  };
  createdAt: string;
  updatedAt: string;
};

const ROOT = path.join(process.cwd(), ".data", "runner");
const WS_FILE = path.join(ROOT, "workspaces.json");
const JOBS = path.join(ROOT, "jobs");
const ONLINE_MS = 30_000;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID().slice(0, 6)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

// ---- Auth ------------------------------------------------------------------------------------

/** The runner proves itself with RUNNER_TOKEN (a shared secret in both places). */
export function runnerAuthorized(header: string | null): boolean {
  const token = process.env.RUNNER_TOKEN;
  if (!token || token.length < 16 || !header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(token);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

export const runnerConfigured = () => (process.env.RUNNER_TOKEN ?? "").length >= 16;

// ---- Workspaces ------------------------------------------------------------------------------

export async function loadWorkspaces(): Promise<Record<string, Workspace>> {
  try { return JSON.parse(await fs.readFile(WS_FILE, "utf8")); } catch { return {}; }
}

export function online(w: Workspace) {
  return Date.now() - Date.parse(w.lastSeen) < ONLINE_MS;
}

export async function heartbeat(list: Partial<Workspace>[]): Promise<Record<string, Workspace>> {
  const all = await loadWorkspaces();
  const now = new Date().toISOString();
  for (const w of list.slice(0, 20)) {
    if (!w.id || !/^[a-z0-9-]{1,40}$/.test(w.id)) continue;
    all[w.id] = {
      id: w.id,
      name: String(w.name ?? w.id).slice(0, 60),
      path: String(w.path ?? "").slice(0, 260),
      kind: String(w.kind ?? "other").slice(0, 20),
      git: !!w.git,
      branch: String(w.branch ?? "").slice(0, 120),
      dirty: !!w.dirty,
      lastSeen: now,
    };
  }
  await writeJson(WS_FILE, all);
  return all;
}

// ---- Jobs ------------------------------------------------------------------------------------

const jobFile = (id: string) => path.join(JOBS, `${safe(id)}.json`);

export async function loadJob(id: string): Promise<Job | null> {
  try { return JSON.parse(await fs.readFile(jobFile(id), "utf8")); } catch { return null; }
}

export async function saveJob(j: Job) {
  j.updatedAt = new Date().toISOString();
  if (j.events.length > 200) j.events = j.events.slice(-200);
  await writeJson(jobFile(j.id), j);
}

export async function listJobs(filter: { member?: string; workspaceId?: string; status?: JobStatus[] } = {}, limit = 30): Promise<Job[]> {
  let names: string[] = [];
  try { names = (await fs.readdir(JOBS)).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out: Job[] = [];
  for (const n of names) {
    try {
      const j: Job = JSON.parse(await fs.readFile(path.join(JOBS, n), "utf8"));
      if (filter.member && j.member !== filter.member) continue;
      if (filter.workspaceId && j.workspaceId !== filter.workspaceId) continue;
      if (filter.status && !filter.status.includes(j.status)) continue;
      out.push(j);
    } catch { /* skip */ }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export const DEFAULT_BUDGET: Record<JobKind, number> = { explore: 0.5, work: 3, merge: 0, discard: 0 };

export async function createJob(init: Pick<Job, "kind" | "member" | "workspaceId" | "title" | "prompt"> & Partial<Pick<Job, "source" | "budgetUsd">>): Promise<Job> {
  const now = new Date().toISOString();
  const j: Job = {
    id: crypto.randomUUID(),
    ...init,
    title: init.title.slice(0, 160),
    prompt: init.prompt.slice(0, 40000),
    budgetUsd: init.budgetUsd ?? DEFAULT_BUDGET[init.kind],
    status: "queued",
    events: [{ at: now, kind: "status", text: "Waiting for the runner on your PC." }],
    createdAt: now,
    updatedAt: now,
  };
  await saveJob(j);
  return j;
}

/** The runner asks for work: the oldest queued job for a workspace it serves (one at a time each). */
export async function claimNext(workspaceIds: string[]): Promise<Job | null> {
  const running = await listJobs({ status: ["running"] }, 200);
  const busy = new Set(running.map((j) => j.workspaceId));
  const queued = (await listJobs({ status: ["queued"] }, 200))
    .filter((j) => workspaceIds.includes(j.workspaceId) && !busy.has(j.workspaceId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const j = queued[0];
  if (!j) return null;
  j.status = "running";
  j.events.push({ at: new Date().toISOString(), kind: "status", text: "The runner picked it up." });
  await saveJob(j);
  return j;
}

export const ENDED: JobStatus[] = ["done", "failed", "cancelled"];

/** Wait (polling) for a job to end, up to a time limit. Used by an agent's explore tool. */
export async function waitForJob(id: string, timeoutMs: number): Promise<Job | null> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const j = await loadJob(id);
    if (!j || ENDED.includes(j.status)) return j;
    if (Date.now() > until) return j;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** Public view: never the raw prompt of another member's job; everything else is the owner's own. */
export function jobView(j: Job) {
  return { ...j, prompt: j.prompt.length > 4000 ? `${j.prompt.slice(0, 4000)}…` : j.prompt };
}
