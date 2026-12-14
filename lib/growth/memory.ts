// Agent life: what each agent has learned and how it's doing, per household member.
//   .data/members/<member>/growth/<agent id>.json   (AgentGrowth)
//
// Nothing here trains a model. Agents "learn" by rewriting their own notes and lessons, which
// are fed back into every work order they run (lib/pipeline/orchestrator.ts):
//   notes      durable facts about the owner, the project and how they like things done (Sleep)
//   lessons    rules of thumb drawn from review failures, corrections and practice; each one is
//              screened by the reviewer, and follows the trust ladder: a rung-1 agent's lessons
//              wait for the owner, a rung-2+ agent's lessons apply once the reviewer passes them
//   teammates  working agreements with other agents: what each needs from the other (Huddle)
//   skills     practice and review results per check, so practice targets the weakest one
//
// Needs (0 = urgent, 1 = fine) are worked out from timestamps and backlog, so they keep moving
// while nobody plays; the activities that restore them only run while the game is open.

import { promises as fs } from "node:fs";
import path from "node:path";

export type Activity = "sleep" | "play" | "huddle";
export type Lesson = {
  id: string;
  text: string;
  source: Activity;
  check?: string;
  state: "pending" | "applied" | "rejected";
  reviewer?: { pass: boolean; reason: string };
  createdAt: string;
};
export type Teammate = { name: string; notes: string; updatedAt: string };
export type AgentGrowth = {
  agentId: string;
  name: string;
  notes: string[];
  lessons: Lesson[];
  teammates: Record<string, Teammate>;
  skills: Record<string, { tries: number; passes: number }>;
  lastSleep: string;
  lastPlay: string;
  lastHuddle: string;
  /** Work orders up to this time have been consolidated by Sleep. */
  sleptThrough: string;
  log: { at: string; activity: Activity; summary: string; usd: number }[];
};
export type Needs = { energy: number; memory: number; practice: number; teamwork: number | null };

const ROOT = path.join(process.cwd(), ".data", "members");
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
const file = (member: string, agentId: string) => path.join(ROOT, safe(member), "growth", `${safe(agentId)}.json`);
const MAX_NOTES = 20;
const MAX_LESSONS = 40;

export function blankGrowth(agentId: string, name: string): AgentGrowth {
  const now = new Date().toISOString();
  return { agentId, name, notes: [], lessons: [], teammates: {}, skills: {}, lastSleep: now, lastPlay: "", lastHuddle: "", sleptThrough: now, log: [] };
}

export async function loadGrowth(member: string, agentId: string, name = ""): Promise<AgentGrowth> {
  try {
    const g = JSON.parse(await fs.readFile(file(member, agentId), "utf8")) as AgentGrowth;
    return { ...blankGrowth(agentId, name || g.name), ...g };
  } catch {
    return blankGrowth(agentId, name);
  }
}

export async function saveGrowth(member: string, g: AgentGrowth) {
  g.notes = g.notes.slice(0, MAX_NOTES);
  // Keep pending and applied lessons; drop the oldest rejected ones first.
  if (g.lessons.length > MAX_LESSONS) {
    const keep = g.lessons.filter((l) => l.state !== "rejected");
    const rej = g.lessons.filter((l) => l.state === "rejected").slice(-Math.max(0, MAX_LESSONS - keep.length));
    g.lessons = [...keep.slice(-MAX_LESSONS), ...rej];
  }
  g.log = g.log.slice(-30);
  const f = file(member, g.agentId);
  await fs.mkdir(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(g, null, 2));
  await fs.rename(tmp, f);
}

export async function listGrowth(member: string): Promise<AgentGrowth[]> {
  const dir = path.join(ROOT, safe(member), "growth");
  let names: string[] = [];
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out: AgentGrowth[] = [];
  for (const n of names) {
    try { out.push(JSON.parse(await fs.readFile(path.join(dir, n), "utf8"))); } catch { /* skip */ }
  }
  return out;
}

const hoursSince = (iso: string) => (iso ? (Date.now() - Date.parse(iso)) / 3_600_000 : Infinity);
const clamp = (x: number) => Math.max(0, Math.min(1, x));

/**
 * How the agent is doing. backlog = finished work orders not yet slept on.
 * Energy falls with work and time awake; Memory with backlog; Practice with time since the last
 * drill (faster if a check keeps failing); Teamwork with time since the last huddle.
 */
export function needsOf(g: AgentGrowth, backlog: number, hasTeammates: boolean): Needs {
  const weakest = Object.values(g.skills).reduce((m, s) => Math.min(m, s.tries ? s.passes / s.tries : 1), 1);
  return {
    energy: clamp(1 - 0.12 * backlog - hoursSince(g.lastSleep) / 48),
    memory: clamp(1 - backlog / 5),
    practice: clamp(1 - (hoursSince(g.lastPlay) === Infinity ? 1 : hoursSince(g.lastPlay) / 24) - (weakest < 0.8 ? 0.25 : 0)),
    teamwork: hasTeammates ? clamp(1 - (hoursSince(g.lastHuddle) === Infinity ? 1 : hoursSince(g.lastHuddle) / 36)) : null,
  };
}

/** What gets fed into an agent's work: its notes, applied lessons and teammate agreements. */
export async function memoryFor(member: string, agentId: string, teammateIds: string[] | "all" = "all"): Promise<string> {
  const g = await loadGrowth(member, agentId);
  const lessons = g.lessons.filter((l) => l.state === "applied").slice(-10);
  const team = (teammateIds === "all" ? Object.keys(g.teammates) : teammateIds).map((id) => g.teammates[id]).filter(Boolean);
  const parts: string[] = [];
  if (g.notes.length) parts.push(`What you know about this owner and their work:\n${g.notes.slice(0, 12).map((n) => `- ${n}`).join("\n")}`);
  if (lessons.length) parts.push(`Lessons you've learned (follow them):\n${lessons.map((l) => `- ${l.text}`).join("\n")}`);
  if (team.length) parts.push(`Working agreements with your teammates:\n${team.map((t) => `- With the ${t.name}: ${t.notes}`).join("\n")}`);
  return parts.join("\n\n");
}

/** For a meeting: the working agreements between the agents in the room. */
export async function teamContext(member: string, agentIds: string[]): Promise<string> {
  const lines: string[] = [];
  for (const id of agentIds) {
    const g = await loadGrowth(member, id);
    for (const other of agentIds) {
      if (other === id || !g.teammates[other]) continue;
      if (id > other && (await loadGrowth(member, other)).teammates[id]) continue; // one line per pair
      lines.push(`- ${g.name || id} and ${g.teammates[other].name}: ${g.teammates[other].notes}`);
    }
  }
  return lines.slice(0, 12).join("\n");
}

// ---- Household growth budget ----------------------------------------------------------------

const BUDGET_FILE = path.join(process.cwd(), ".data", "growth-budget.json");
export type GrowthBudget = { capUsd: number; days: Record<string, number> };
export const DEFAULT_CAP = 1;
export const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

export async function loadBudget(): Promise<GrowthBudget> {
  try {
    const b = JSON.parse(await fs.readFile(BUDGET_FILE, "utf8"));
    return { capUsd: Number(b.capUsd) > 0 ? Number(b.capUsd) : DEFAULT_CAP, days: b.days ?? {} };
  } catch {
    return { capUsd: DEFAULT_CAP, days: {} };
  }
}

export async function saveBudget(b: GrowthBudget) {
  const keys = Object.keys(b.days).sort().slice(-31); // a month of history
  b.days = Object.fromEntries(keys.map((k) => [k, b.days[k]]));
  await fs.mkdir(path.dirname(BUDGET_FILE), { recursive: true });
  await fs.writeFile(BUDGET_FILE, JSON.stringify(b, null, 2));
}

export async function spendToday(usd: number) {
  const b = await loadBudget();
  const k = dayKey();
  b.days[k] = Math.round(((b.days[k] ?? 0) + usd) * 1e6) / 1e6;
  await saveBudget(b);
}
