// Work orders (tasks) and each agent's record on the trust ladder, per household member:
//   .data/members/<member>/work/tasks/<task id>.json
//   .data/members/<member>/work/agents.json   { <agent id>: AgentRecord }
// Local disk only, like the rest of .data (see lib/household.ts on deployment).

import { promises as fs } from "node:fs";
import path from "node:path";
import { Cost, zeroCost, addCost } from "./pricing";
import { CheckResult } from "./judge";
import { PendingAction } from "./tools";

export const STAGES = ["brief", "restate", "premise", "build", "verify", "approve", "done"] as const;
export type Stage = (typeof STAGES)[number];
export type Status = "running" | "waiting" | "done" | "rejected" | "cancelled" | "failed";

export type Attempt = { output: string; checks: CheckResult[]; pass: boolean; notes: string; at: string };
export type TaskEvent = { at: string; stage: Stage; note: string; ms?: number };

export type Task = {
  id: string;
  agentId: string;
  agentName: string;
  member: string;
  brief: string;
  path: "light" | "full";
  stage: Stage;
  status: Status;
  /** What the owner must decide while status is "waiting". */
  waitingFor?: "confirm" | "premise" | "approve" | "review-failed";
  restatement?: { goal: string; assumptions: string[]; outcome: string };
  corrections: string[];
  premise?: { verdict: "ok" | "concern" | "fatal"; issue: string; suggestion: string };
  attempts: Attempt[];
  actions: PendingAction[];
  rung: number;
  events: TaskEvent[];
  cost: Cost;
  stageMs: Partial<Record<Stage, number>>;
  error?: string;
  /** Part of an Agency goal (lib/pipeline/agency.ts): the plan stands in for the restatement. */
  goalId?: string;
  autoConfirm?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AgentRecord = {
  rung: number;
  tasks: number;
  done: number;
  firstTryPasses: number;
  checksRun: number;
  checksPassed: number;
  spendUsd: number;
  monthly: Record<string, number>; // "2026-12" → USD
  promotedAt?: string;
};

const ROOT = path.join(process.cwd(), ".data", "members");
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
const workDir = (member: string) => path.join(ROOT, safe(member), "work");
const taskFile = (member: string, id: string) => path.join(workDir(member), "tasks", `${safe(id)}.json`);

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

export async function loadTask(member: string, id: string): Promise<Task | null> {
  try { return JSON.parse(await fs.readFile(taskFile(member, id), "utf8")); } catch { return null; }
}

export async function saveTask(t: Task): Promise<void> {
  t.updatedAt = new Date().toISOString();
  await writeJson(taskFile(t.member, t.id), t);
}

export async function listTasks(member: string, agentId?: string, limit = 30): Promise<Task[]> {
  const dir = path.join(workDir(member), "tasks");
  let names: string[] = [];
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")); } catch { return []; }
  const all: Task[] = [];
  for (const n of names) {
    try { all.push(JSON.parse(await fs.readFile(path.join(dir, n), "utf8"))); } catch { /* skip */ }
  }
  return all.filter((t) => !agentId || t.agentId === agentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export function newTask(init: Pick<Task, "id" | "agentId" | "agentName" | "member" | "brief" | "rung"> & Partial<Pick<Task, "goalId" | "autoConfirm">>): Task {
  const now = new Date().toISOString();
  return { ...init, path: "full", stage: "brief", status: "running", corrections: [], attempts: [], actions: [], events: [], cost: zeroCost(), stageMs: {}, createdAt: now, updatedAt: now };
}

const blank = (rung: number): AgentRecord => ({ rung, tasks: 0, done: 0, firstTryPasses: 0, checksRun: 0, checksPassed: 0, spendUsd: 0, monthly: {} });

export async function loadAgents(member: string): Promise<Record<string, AgentRecord>> {
  try { return JSON.parse(await fs.readFile(path.join(workDir(member), "agents.json"), "utf8")); } catch { return {}; }
}

export async function agentRecord(member: string, agentId: string, startRung: number): Promise<AgentRecord> {
  return (await loadAgents(member))[agentId] ?? blank(startRung);
}

/** Read-modify-write one agent's record. */
export async function updateAgent(member: string, agentId: string, startRung: number, fn: (r: AgentRecord) => void): Promise<AgentRecord> {
  const all = await loadAgents(member);
  const r = all[agentId] ?? blank(startRung);
  fn(r);
  all[agentId] = r;
  await writeJson(path.join(workDir(member), "agents.json"), all);
  return r;
}

/** Add spend that happened outside a work order (meeting plans, minutes, growth activities). */
export async function chargeAgent(member: string, agentId: string, startRung: number, usd: number) {
  if (!(usd > 0)) return;
  await updateAgent(member, agentId, startRung, (r) => {
    r.spendUsd = Math.round((r.spendUsd + usd) * 1e6) / 1e6;
    const k = monthKey();
    r.monthly[k] = Math.round(((r.monthly[k] ?? 0) + usd) * 1e6) / 1e6;
  });
}

export function monthKey(d = new Date()) {
  return d.toISOString().slice(0, 7);
}

/** Pipeline spend this month across all of a member's agents. */
export async function monthSpend(member: string): Promise<number> {
  const key = monthKey();
  return Object.values(await loadAgents(member)).reduce((s, r) => s + (r.monthly[key] ?? 0), 0);
}

export { addCost };
