// Agency goals: the meeting room. Instead of briefing one agent, the owner gives the whole
// Agency a goal. The lead (or the first seat) turns it into a plan: one assignment per agent
// that has a part to play, in rounds, where later rounds get what earlier rounds delivered.
// Each assignment then runs as an ordinary work order (lib/pipeline/orchestrator.ts) for its
// agent, at that agent's trust rung. When every assignment has ended, the lead writes minutes.
//
// Autonomy (per Agency, overridable per goal):
//   hands-on  you confirm the plan, and each agent also restates its assignment to you
//   plan      you confirm the plan; agents then work without restating (default)
//   go        the plan starts as soon as the lead makes it
// One-way actions always wait for approval, whatever the autonomy.
//
//   .data/members/<member>/work/goals/<goal id>.json
//   .data/members/<member>/work/agencies.json   { <floor>: { autonomy } }

import Anthropic from "@anthropic-ai/sdk";
import { promises as fs } from "node:fs";
import path from "node:path";
import { AgencyInfo, charterOf } from "./charters";
import { Cost, costOf, addCost, zeroCost } from "./pricing";
import { loadTask, Task } from "./store";

export const AUTONOMY = ["hands-on", "plan", "go"] as const;
export type Autonomy = (typeof AUTONOMY)[number];
export const AUTONOMY_LABELS: Record<Autonomy, string> = {
  "hands-on": "Hands-on: I confirm the plan and each agent's take on it",
  plan: "Plan first: I confirm the plan, then agents work",
  go: "Go: agents start as soon as the lead plans",
};

export type Assignment = {
  slot: string;
  title: string;
  agentId: string;
  brief: string;
  why: string;
  round: number;
  taskId?: string;
};

export type GoalStatus = "planning" | "waiting" | "working" | "wrapping" | "done" | "cancelled" | "failed";
export type Goal = {
  id: string;
  member: string;
  floor: number;
  agency: string;
  goal: string;
  choice: Autonomy | "default";
  autonomy: Autonomy;
  status: GoalStatus;
  plan?: { summary: string; assignments: Assignment[] };
  minutes?: string;
  cost: Cost;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

const ROOT = path.join(process.cwd(), ".data", "members");
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
const goalsDir = (member: string) => path.join(ROOT, safe(member), "work", "goals");

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

type AgencySettings = { autonomy: Autonomy; workspace?: string };

export async function agencySettings(member: string, floor: number): Promise<AgencySettings> {
  try {
    const all = JSON.parse(await fs.readFile(path.join(ROOT, safe(member), "work", "agencies.json"), "utf8"));
    const a = all[String(floor)] ?? {};
    return { autonomy: (AUTONOMY as readonly string[]).includes(a.autonomy) ? a.autonomy : "plan", workspace: typeof a.workspace === "string" && a.workspace ? a.workspace : undefined };
  } catch {
    return { autonomy: "plan" };
  }
}

async function updateAgency(member: string, floor: number, fn: (s: AgencySettings) => void) {
  const file = path.join(ROOT, safe(member), "work", "agencies.json");
  let all: Record<string, AgencySettings> = {};
  try { all = JSON.parse(await fs.readFile(file, "utf8")); } catch { /* new */ }
  const s = all[String(floor)] ?? { autonomy: "plan" };
  fn(s);
  all[String(floor)] = s;
  await writeJson(file, all);
}

export async function setAgencyAutonomy(member: string, floor: number, autonomy: Autonomy) {
  await updateAgency(member, floor, (s) => { s.autonomy = autonomy; });
}

/** Link the Agency to a project folder the local runner serves ("" unlinks). */
export async function setAgencyWorkspace(member: string, floor: number, workspace: string) {
  await updateAgency(member, floor, (s) => { s.workspace = workspace || undefined; });
}

export async function loadGoal(member: string, id: string): Promise<Goal | null> {
  try { return JSON.parse(await fs.readFile(path.join(goalsDir(member), `${safe(id)}.json`), "utf8")); } catch { return null; }
}

export async function saveGoal(g: Goal) {
  g.updatedAt = new Date().toISOString();
  await writeJson(path.join(goalsDir(g.member), `${safe(g.id)}.json`), g);
}

export async function listGoals(member: string, floor: number, limit = 20): Promise<Goal[]> {
  let names: string[] = [];
  try { names = (await fs.readdir(goalsDir(member))).filter((n) => n.endsWith(".json")); } catch { return []; }
  const all: Goal[] = [];
  for (const n of names) {
    try { all.push(JSON.parse(await fs.readFile(path.join(goalsDir(member), n), "utf8"))); } catch { /* skip */ }
  }
  return all.filter((g) => g.floor === floor).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

const textOf = (m: Anthropic.Message) => m.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();

/** Who runs the meeting: the lead if the Agency has one, else its first seat. */
export function chairOf(a: AgencyInfo) {
  return a.roster.find((s) => s.slot === "lead") ?? a.roster[0];
}

/** Extra context about how the team works together (filled by agent growth; may be empty). */
export type TeamContext = (agentIds: string[]) => Promise<string>;

/** The lead turns the goal into assignments. */
export async function planGoal(g: Goal, agency: AgencyInfo, owner: string, client: Anthropic, team: TeamContext): Promise<void> {
  const chair = chairOf(agency);
  if (!chair) throw new Error("This Agency has nobody seated yet.");
  const charter = await charterOf(chair.agentId, owner);
  if (!charter) throw new Error("The Agency lead couldn't be found.");
  const roster = agency.roster.map((s) => `- ${s.slot}: ${s.title}${s.skills.length ? ` (skills: ${s.skills.join(", ")})` : ""}`).join("\n");
  const teamNotes = await team(agency.roster.map((s) => s.agentId));
  const system = `${charter.rolePrompt}\n\n[[stage:plan]] You are chairing a meeting of ${agency.firm} for ${owner}'s "${agency.name}" project. ${owner} has given the whole team a goal. Split it into assignments for your team.
Your team:
${roster}
${teamNotes ? `\nHow your team works together:\n${teamNotes}\n` : ""}
${agency.workspace ? `The team can read the project's real code on ${owner}'s PC ("${agency.workspace}") and hand approved work orders to Claude Code there, so plan concrete, checkable work.\n` : ""}Rules:
- Give an assignment only to a teammate who has a real part to play; at most one per teammate, and include yourself only if you must.
- Each brief must stand on its own: the deliverable, what done looks like, and any constraint from the goal.
- Use rounds: round 1 work can start at once; round 2 work needs round 1's results (it will receive them); avoid a round 3 unless essential.
Answer with ONLY JSON: {"summary": "<the plan in 1-2 sentences>", "assignments": [{"slot": "<slot>", "round": 1|2|3, "brief": "<the assignment>", "why": "<why this teammate>"}]}`;
  const msg = await client.messages.create({ model: charter.model, max_tokens: 2000, system, messages: [{ role: "user", content: `GOAL:\n${g.goal}` }] });
  g.cost = addCost(g.cost, costOf(charter.model, msg.usage));
  let parsed: { summary?: string; assignments?: { slot?: string; round?: number; brief?: string; why?: string }[] } = {};
  try { parsed = JSON.parse(textOf(msg).match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { parsed = {}; }
  const seen = new Set<string>();
  const assignments: Assignment[] = [];
  for (const a of parsed.assignments ?? []) {
    const seat = agency.roster.find((s) => s.slot === a.slot);
    if (!seat || seen.has(seat.slot) || !a.brief) continue;
    seen.add(seat.slot);
    assignments.push({
      slot: seat.slot, title: seat.title, agentId: seat.agentId,
      brief: String(a.brief).slice(0, 3000), why: String(a.why ?? "").slice(0, 400),
      round: Math.min(3, Math.max(1, Number(a.round) || 1)),
    });
  }
  if (!assignments.length) throw new Error("The lead couldn't turn that goal into assignments. Try stating the outcome you want.");
  g.plan = { summary: String(parsed.summary ?? "").slice(0, 800), assignments };
}

/** The brief an assignment runs with: the goal, its part, and what earlier rounds delivered. */
export async function assignmentBrief(g: Goal, a: Assignment): Promise<string> {
  const parts = [`Agency goal from the owner: ${g.goal}`, `Your assignment (round ${a.round}): ${a.brief}`];
  const earlier = (g.plan?.assignments ?? []).filter((x) => x.round < a.round && x.taskId);
  for (const x of earlier) {
    const t = await loadTask(g.member, x.taskId!);
    const out = t?.attempts.at(-1)?.output;
    if (out) parts.push(`Delivered by the ${x.title} in round ${x.round}:\n<<<\n${out.slice(0, 6000)}\n>>>`);
  }
  return parts.join("\n\n");
}

export type AssignmentState = { slot: string; status: Task["status"] | "not started"; stage?: string; waitingFor?: string; pass?: boolean };

/** Where each assignment stands, from its work order. */
export async function goalProgress(g: Goal): Promise<AssignmentState[]> {
  const out: AssignmentState[] = [];
  for (const a of g.plan?.assignments ?? []) {
    const t = a.taskId ? await loadTask(g.member, a.taskId) : null;
    out.push(t ? { slot: a.slot, status: t.status, stage: t.stage, waitingFor: t.waitingFor, pass: t.attempts.at(-1)?.pass } : { slot: a.slot, status: "not started" });
  }
  return out;
}

const ENDED = new Set(["done", "rejected", "cancelled", "failed"]);
export function allEnded(states: AssignmentState[]) {
  return states.length > 0 && states.every((s) => ENDED.has(s.status));
}
export function roundReady(g: Goal, states: AssignmentState[], round: number) {
  return (g.plan?.assignments ?? []).filter((a) => a.round < round).every((a) => ENDED.has(states.find((s) => s.slot === a.slot)?.status ?? ""));
}

/** The lead's minutes once every assignment has ended. */
export async function wrapGoal(g: Goal, agency: AgencyInfo, owner: string, client: Anthropic): Promise<void> {
  const chair = chairOf(agency);
  const charter = chair ? await charterOf(chair.agentId, owner) : null;
  if (!charter) throw new Error("The Agency lead couldn't be found.");
  const reports: string[] = [];
  for (const a of g.plan?.assignments ?? []) {
    const t = a.taskId ? await loadTask(g.member, a.taskId) : null;
    const last = t?.attempts.at(-1);
    reports.push(`## ${a.title} (${t?.status ?? "not started"}${last ? `, review ${last.checks.filter((c) => c.pass).length}/${last.checks.length}` : ""})\nAssignment: ${a.brief}\n${last?.output ? `Delivered:\n${last.output.slice(0, 5000)}` : "Nothing delivered."}`);
  }
  const system = `${charter.rolePrompt}\n\n[[stage:minutes]] Write the meeting minutes for ${owner}: what the team delivered against the goal, what is still open or failed review, decisions ${owner} needs to make, and next steps with owners. Be concise and factual; don't claim anything a report doesn't show.`;
  const msg = await client.messages.create({ model: charter.model, max_tokens: 2500, system, messages: [{ role: "user", content: `GOAL: ${g.goal}\n\nPLAN: ${g.plan?.summary ?? ""}\n\n${reports.join("\n\n")}` }] });
  g.cost = addCost(g.cost, costOf(charter.model, msg.usage));
  g.minutes = textOf(msg).slice(0, 20000);
}

export function newGoal(init: Pick<Goal, "id" | "member" | "floor" | "agency" | "goal" | "choice" | "autonomy">): Goal {
  const now = new Date().toISOString();
  return { ...init, status: "planning", cost: zeroCost(), createdAt: now, updatedAt: now };
}
