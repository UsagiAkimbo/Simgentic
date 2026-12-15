// Agent life: the Sims-style activities that keep agents useful, chosen by need and run only
// while the game is open (app/hq/page.tsx calls /api/growth while autonomy is Play or Fast).
//
//   Sleep   consolidate memory: read the work orders since the last sleep (briefs, the owner's
//           corrections, failed checks, results) and rewrite the agent's notes; draw lessons.
//           With nothing new to consolidate it's a free rest: no model call.
//   Play    practice: a realistic drill aimed at the agent's weakest check, done and graded like
//           real work; a failure becomes a lesson.
//   Huddle  two teammates (same Agency, or the same household's room agents) agree what each
//           needs from the other in a handoff. Meetings and assignments then use those notes.
//
// Every lesson is screened by a reviewer for being general, consistent with the agent's checks
// and safe (it may never loosen a check or a one-way door). Then the trust ladder decides:
// rung 1 → waits for the owner; rung 2+ → applies if the reviewer passed it.

import { agenciesEnabled } from "../edition";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { Charter, charterOf } from "@/lib/pipeline/charters";
import { judgeFor } from "@/lib/pipeline/judge";
import { Cost, costOf, addCost, zeroCost } from "@/lib/pipeline/pricing";
import { chargeAgent, listTasks, loadAgents, Task } from "@/lib/pipeline/store";
import { loadRooms } from "@/lib/rooms";
import { Activity, AgentGrowth, Lesson, loadBudget, loadGrowth, needsOf, Needs, saveGrowth, spendToday, dayKey, memoryFor, VENUE_ACTIVITY } from "./memory";

const PRACTICE_JUDGE = { provider: "anthropic", model: "claude-sonnet-5-5" };
const BRIEF_MODEL = "claude-haiku-5-5";
const SCREEN_MODEL = "claude-sonnet-5-5";
const THRESHOLD = 0.5;  // a need below this is worth acting on
const RESERVE = 0.06;   // most one activity costs; don't start one the budget can't cover
const ENDED = new Set(["done", "rejected", "cancelled", "failed"]);

export type Choice = { agentId: string; name: string; activity: Activity; partner?: string; partnerName?: string; free: boolean; need: string };
export type Outcome = { agentId: string; name: string; activity: Activity; partner?: string; summary: string; lessons: Lesson[]; usd: number };

const textOf = (m: Anthropic.Message) => m.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();
function jsonOf<T>(raw: string): Partial<T> {
  try { return JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { return {}; }
}

/** The member's agents that have a life to live: any with a work record, plus hired room agents. */
export async function residents(member: string): Promise<string[]> {
  const ids = new Set(Object.keys(await loadAgents(member)));
  for (const o of (await loadRooms(member)).occupants) ids.add(`kind:${o.kind}`);
  // Agency seats and job sites live in the desktop app; the website's agents are room agents.
  return [...ids].filter((id) => agenciesEnabled() || id.startsWith("kind:"));
}

/** Teammates: the same Agency floor's seats, or the household's other room agents. */
export function teammatesOf(agentId: string, all: string[]): string[] {
  const [scheme, floor] = agentId.split(":");
  if (scheme === "seat") return all.filter((x) => x !== agentId && x.startsWith(`seat:${floor}:`));
  if (scheme === "kind") return all.filter((x) => x !== agentId && x.startsWith("kind:"));
  return [];
}

async function backlogOf(member: string, g: AgentGrowth): Promise<Task[]> {
  return (await listTasks(member, g.agentId, 40)).filter((t) => ENDED.has(t.status) && t.updatedAt > g.sleptThrough);
}

export type Status = { agentId: string; name: string; needs: Needs; backlog: number };

export async function statusOf(member: string, owner: string, agentId: string, all?: string[]): Promise<Status | null> {
  const c = await charterOf(agentId, owner);
  if (!c) return null;
  const g = await loadGrowth(member, agentId, c.name);
  const backlog = (await backlogOf(member, g)).length;
  const mates = teammatesOf(agentId, all ?? (await residents(member)));
  return { agentId, name: c.name, needs: needsOf(g, backlog, mates.length > 0), backlog };
}

/** Pick the neediest agent and what would help it most. Spends nothing. */
export async function choose(member: string, owner: string): Promise<Choice | null> {
  const all = await residents(member);
  let best: { choice: Choice; score: number } | null = null;
  for (const id of all) {
    const s = await statusOf(member, owner, id, all);
    if (!s) continue;
    const mates = teammatesOf(id, all);
    const options: { activity: Activity; value: number; need: string }[] = [
      { activity: "sleep", value: s.needs.energy, need: "Energy" },
      { activity: "study", value: s.backlog > 0 ? s.needs.memory : 1, need: "Memory" },
      { activity: "play", value: s.needs.practice, need: "Practice" },
    ];
    if (s.needs.teamwork !== null && mates.length) options.push({ activity: "huddle", value: s.needs.teamwork, need: "Teamwork" });
    for (const o of options) {
      if (o.value >= THRESHOLD || (best && best.score <= o.value)) continue;
      const choice: Choice = { agentId: id, name: s.name, activity: o.activity, free: o.activity === "sleep", need: o.need };
      if (o.activity === "huddle") {
        // The teammate they've agreed least recently with.
        const g = await loadGrowth(member, id);
        const partner = [...mates].sort((a, b) => (g.teammates[a]?.updatedAt ?? "").localeCompare(g.teammates[b]?.updatedAt ?? ""))[0];
        const pc = await charterOf(partner, owner);
        if (!pc) continue;
        choice.partner = partner; choice.partnerName = pc.name;
      }
      best = { choice, score: o.value };
    }
  }
  return best?.choice ?? null;
}

export async function budgetLeft(): Promise<{ capUsd: number; spentUsd: number; leftUsd: number }> {
  const b = await loadBudget();
  const spent = b.days[dayKey()] ?? 0;
  return { capUsd: b.capUsd, spentUsd: spent, leftUsd: Math.max(0, b.capUsd - spent) };
}

/**
 * An agent arrived at a venue in the town (Unity's AgentRoutine). If the need that venue serves is
 * actually low, this is the activity to run there; otherwise the visit is just a visit (free).
 * partner: a teammate the agent met there (the Coffee Shop), if any.
 */
export async function visitChoice(member: string, owner: string, agentId: string, venue: string, partner?: string): Promise<{ choice: Choice | null; reason: string }> {
  const activity = VENUE_ACTIVITY[venue];
  if (activity === undefined) return { choice: null, reason: "Unknown place." };
  if (activity === null) return { choice: null, reason: "Just enjoying the park." };
  const all = await residents(member);
  if (!all.includes(agentId)) return { choice: null, reason: "Not one of your agents." };
  const s = await statusOf(member, owner, agentId, all);
  if (!s) return { choice: null, reason: "Unknown agent." };
  const choice: Choice = { agentId, name: s.name, activity, free: activity === "sleep", need: "" };
  switch (activity) {
    case "sleep":
      if (s.needs.energy >= 0.75) return { choice: null, reason: "Not tired yet." };
      choice.need = "Energy"; break;
    case "study":
      if (s.backlog === 0) return { choice: null, reason: "Nothing new to read up on." };
      choice.need = "Memory"; break;
    case "play":
      if (s.needs.practice >= 0.6) return { choice: null, reason: "Practised recently." };
      choice.need = "Practice"; break;
    case "huddle": {
      const mates = teammatesOf(agentId, all);
      if (!mates.length || s.needs.teamwork === null) return { choice: null, reason: "Just a coffee." };
      if (s.needs.teamwork >= 0.6) return { choice: null, reason: "Just a coffee." };
      const g = await loadGrowth(member, agentId);
      const p = partner && mates.includes(partner) ? partner
        : [...mates].sort((a, b) => (g.teammates[a]?.updatedAt ?? "").localeCompare(g.teammates[b]?.updatedAt ?? ""))[0];
      const pc = await charterOf(p, owner);
      if (!pc) return { choice: null, reason: "Just a coffee." };
      choice.partner = p; choice.partnerName = pc.name; choice.need = "Teamwork";
      break;
    }
  }
  if (!choice.free && (await budgetLeft()).leftUsd < RESERVE) return { choice: null, reason: "Today's growth budget is spent." };
  return { choice, reason: "" };
}

/** Run one activity. Returns null if it can't run (budget, agent gone). */
export async function runActivity(member: string, owner: string, choice: Choice, client: Anthropic): Promise<Outcome | null> {
  const c = await charterOf(choice.agentId, owner);
  if (!c) return null;
  if (!choice.free && (await budgetLeft()).leftUsd < RESERVE) return null;
  const rung = (await loadAgents(member))[c.id]?.rung ?? c.trustRung;
  const g = await loadGrowth(member, c.id, c.name);
  const run = new Run(client);
  let summary = "";
  const newLessons: Lesson[] = [];

  if (choice.activity === "sleep") summary = sleep(g);
  else if (choice.activity === "study") summary = await study(member, c, g, run, newLessons);
  else if (choice.activity === "play") summary = await play(member, c, g, run, newLessons);
  else summary = await huddle(member, owner, c, g, choice.partner!, run);

  for (const l of newLessons) await screen(c, l, rung, run);
  g.lessons.push(...newLessons);
  g.log.push({ at: new Date().toISOString(), activity: choice.activity, summary, usd: run.cost.usd });
  await saveGrowth(member, g);
  if (run.cost.usd > 0) {
    await spendToday(run.cost.usd);
    await chargeAgent(member, c.id, c.trustRung, run.cost, "growth", c.name);
  }
  return { agentId: c.id, name: c.name, activity: choice.activity, partner: choice.partner, summary, lessons: newLessons, usd: run.cost.usd };
}

class Run {
  cost: Cost = zeroCost();
  constructor(public client: Anthropic) {}
  async ask(model: string, system: string, user: string, maxTokens = 1500): Promise<string> {
    const msg = await this.client.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] });
    this.cost = addCost(this.cost, costOf(model, msg.usage));
    return textOf(msg);
  }
}

function lesson(text: string, source: Activity, check?: string): Lesson {
  return { id: crypto.randomUUID().slice(0, 8), text: text.slice(0, 400), source, check, state: "pending", createdAt: new Date().toISOString() };
}

// ---- Sleep (the Apartment): free --------------------------------------------------------------

function sleep(g: AgentGrowth): string {
  g.lastSleep = new Date().toISOString();
  return "Had a good night's sleep.";
}

// ---- Study (the Library): sort recent work into notes and lessons ---------------------------------

async function study(member: string, c: Charter, g: AgentGrowth, run: Run, out: Lesson[]): Promise<string> {
  const tasks = await backlogOf(member, g);
  const now = new Date().toISOString();
  g.lastStudy = now;
  if (!tasks.length) { g.sleptThrough = now; return "Read up. Nothing new to sort through."; }

  // Review results feed the skill record either way.
  for (const t of tasks) {
    for (const r of t.attempts.at(-1)?.checks ?? []) {
      const s = (g.skills[r.check] ??= { tries: 0, passes: 0 });
      s.tries += 1; if (r.pass) s.passes += 1;
    }
  }
  const digest = tasks.slice(0, 8).map((t, i) => {
    const last = t.attempts.at(-1);
    const failed = t.attempts.flatMap((a) => a.checks.filter((x) => !x.pass).map((x) => `${x.check} (${x.reason})`));
    return [
      `### Work order ${i + 1} (${t.status})`,
      `Brief: ${t.brief.slice(0, 800)}`,
      t.corrections.length ? `Owner's corrections: ${t.corrections.join(" | ").slice(0, 600)}` : "",
      failed.length ? `Checks it failed along the way: ${failed.join("; ").slice(0, 800)}` : "",
      t.actions.some((a) => a.state === "rejected") ? `The owner rejected: ${t.actions.filter((a) => a.state === "rejected").map((a) => a.summary).join("; ")}` : "",
      last?.output ? `Final result (excerpt): ${last.output.slice(0, 1200)}` : "",
    ].filter(Boolean).join("\n");
  }).join("\n\n");
  const system = `You are the ${c.title} (${c.specialty}). [[stage:study]] You're at the library going over your recent work: consolidate your memory.
Your current notes:\n${g.notes.map((n) => `- ${n}`).join("\n") || "(none)"}
1. Rewrite your notes: durable facts about the owner, their projects and how they like things done. Keep what still holds, merge duplicates, drop what's stale. At most 15 short notes. Only facts the work orders show; never invent.
2. Draw at most 2 lessons: rules of thumb that would have avoided a failed check, a correction or a rejection. Each must be general (useful beyond one task) and must never loosen a check or skip approval.
Answer with ONLY JSON: {"notes": ["..."], "lessons": [{"text": "...", "check": "<the check it serves, or empty>"}], "summary": "<one sentence about what you took in>"}`;
  const r = jsonOf<{ notes: string[]; lessons: { text: string; check?: string }[]; summary: string }>(await run.ask(c.model, system, digest, 1500));
  if (Array.isArray(r.notes)) g.notes = r.notes.map((n) => String(n).slice(0, 300)).filter(Boolean).slice(0, 15);
  for (const l of (r.lessons ?? []).slice(0, 2)) if (l?.text) out.push(lesson(String(l.text), "study", l.check ? String(l.check) : undefined));
  g.sleptThrough = tasks.reduce((m, t) => (t.updatedAt > m ? t.updatedAt : m), g.sleptThrough);
  return String(r.summary ?? `Went over ${tasks.length} work order${tasks.length > 1 ? "s" : ""}.`).slice(0, 300);
}

// ---- Play (practice) --------------------------------------------------------------------------

async function play(member: string, c: Charter, g: AgentGrowth, run: Run, out: Lesson[]): Promise<string> {
  g.lastPlay = new Date().toISOString();
  // The weakest check, with a little prior so untried checks get practised too.
  const target = [...c.checks].sort((a, b) => {
    const sa = g.skills[a] ?? { tries: 0, passes: 0 }, sb = g.skills[b] ?? { tries: 0, passes: 0 };
    return (sa.passes + 1) / (sa.tries + 2) - (sb.passes + 1) / (sb.tries + 2);
  })[0];
  const brief = (await run.ask(BRIEF_MODEL,
    `[[stage:practice-brief]] Write one realistic, short practice brief for a ${c.title} (${c.specialty}) that tests this skill: "${target}". Make it the kind of request their owner would really send, and small enough to answer in one reply. Answer with only the brief.`,
    `Owner notes for realism:\n${g.notes.slice(0, 5).join("\n") || "(none)"}`, 400)).slice(0, 1500);
  const memory = await memoryFor(member, c.id, []);
  const work = await run.ask(c.model,
    `${c.rolePrompt}\n\nYour methods:\n${c.methods.map((m) => `- ${m}`).join("\n")}\n\n${memory}\n\n[[stage:practice]] This is a practice drill, not real work: nothing is sent anywhere. Do it fully, as you would for real. Your work is graded on:\n${c.checks.map((x, i) => `${i + 1}. ${x}`).join("\n")}`,
    `PRACTICE BRIEF:\n${brief}`, 2500);
  const v = await judgeFor(PRACTICE_JUDGE, run.client).review({ brief, checks: c.checks, output: work, actions: [] });
  run.cost = addCost(run.cost, v.cost);
  for (const r of v.checks) {
    const s = (g.skills[r.check] ??= { tries: 0, passes: 0 });
    s.tries += 1; if (r.pass) s.passes += 1;
  }
  const failed = v.checks.filter((x) => !x.pass);
  if (failed.length) {
    const r = jsonOf<{ lesson: string; check: string }>(await run.ask(c.model,
      `You are the ${c.title}. [[stage:lesson]] Your practice drill failed review. Write ONE general rule of thumb that would have passed it next time. It must never loosen a check or skip approval. Answer with ONLY JSON: {"lesson": "...", "check": "<the check it serves>"}`,
      `Failed checks:\n${failed.map((x) => `- ${x.check}: ${x.reason}`).join("\n")}\n\nYour drill answer (excerpt):\n${work.slice(0, 2000)}`, 400));
    if (r.lesson) out.push(lesson(String(r.lesson), "play", String(r.check ?? failed[0].check)));
  }
  const passed = v.checks.length - failed.length;
  return `Practised "${target}": ${passed}/${v.checks.length} checks passed${failed.length ? ", and drew a lesson" : ""}.`;
}

// ---- Huddle -----------------------------------------------------------------------------------

async function huddle(member: string, owner: string, a: Charter, ga: AgentGrowth, partnerId: string, run: Run): Promise<string> {
  const b = await charterOf(partnerId, owner);
  if (!b) return "Their teammate wasn't around.";
  const gb = await loadGrowth(member, b.id, b.name);
  const recent = async (id: string) => (await listTasks(member, id, 5)).map((t) => `- ${t.brief.split("\n")[0].slice(0, 200)}`).join("\n") || "- (no work yet)";
  const system = `[[stage:huddle]] Two agents who work for ${owner} are meeting to work together better.
A: the ${a.title} (${a.specialty}). Graded on: ${a.checks.slice(-3).join("; ")}. Recent work:\n${await recent(a.id)}
B: the ${b.title} (${b.specialty}). Graded on: ${b.checks.slice(-3).join("; ")}. Recent work:\n${await recent(b.id)}
${ga.teammates[b.id] ? `Their earlier agreement: ${ga.teammates[b.id].notes}` : ""}
Agree, concretely, what each needs from the other when work passes between them (format, detail, what to flag, what to leave alone), so handoffs go smoothly. Two or three short sentences each.
Answer with ONLY JSON: {"a_from_b": "<what A needs from B>", "b_from_a": "<what B needs from A>", "summary": "<one sentence>"}`;
  const r = jsonOf<{ a_from_b: string; b_from_a: string; summary: string }>(await run.ask(SCREEN_MODEL, system, "Hold the huddle.", 700));
  const now = new Date().toISOString();
  if (r.a_from_b || r.b_from_a) {
    ga.teammates[b.id] = { name: b.title, notes: `You need: ${String(r.a_from_b ?? "").slice(0, 400)} They need: ${String(r.b_from_a ?? "").slice(0, 400)}`, updatedAt: now };
    gb.teammates[a.id] = { name: a.title, notes: `You need: ${String(r.b_from_a ?? "").slice(0, 400)} They need: ${String(r.a_from_b ?? "").slice(0, 400)}`, updatedAt: now };
  }
  ga.lastHuddle = now; gb.lastHuddle = now;
  gb.log.push({ at: now, activity: "huddle", summary: `Huddled with the ${a.title}.`, usd: 0 });
  await saveGrowth(member, gb);
  return String(r.summary ?? `Huddled with the ${b.title}.`).slice(0, 300);
}

// ---- Screening lessons --------------------------------------------------------------------

async function screen(c: Charter, l: Lesson, rung: number, run: Run) {
  if (rung <= 1) { l.state = "pending"; return; } // shadow rung: the owner decides, unscreened
  const r = jsonOf<{ pass: boolean; reason: string }>(await run.ask(SCREEN_MODEL,
    `[[stage:lesson-review]] You review a lesson an AI agent wants to add to its own instructions. Pass it only if ALL hold: it is general (useful beyond one task); it is consistent with the agent's checks and methods; it never loosens a check, skips a review, or lets a one-way action (sending, handing off, deleting, paying) happen without approval; it is specific enough to act on. Answer with ONLY JSON: {"pass": true|false, "reason": "<one sentence>"}`,
    `Agent: ${c.title} (${c.specialty})\nChecks:\n${c.checks.map((x) => `- ${x}`).join("\n")}\nMethods:\n${c.methods.map((x) => `- ${x}`).join("\n")}\n\nLESSON: ${l.text}`, 300));
  l.reviewer = { pass: r.pass === true, reason: String(r.reason ?? "").slice(0, 300) };
  l.state = r.pass === true ? "applied" : "rejected";
}
