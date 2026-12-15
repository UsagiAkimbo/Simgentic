import { NextRequest, NextResponse } from "next/server";
import { spendBlock } from "@/lib/usage";
import Anthropic from "@anthropic-ai/sdk";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { charterOf } from "@/lib/pipeline/charters";
import { loadAgents } from "@/lib/pipeline/store";
import { budgetLeft, choose, Choice, residents, runActivity, statusOf, teammatesOf, visitChoice } from "@/lib/growth/activities";
import { loadBudget, loadGrowth, saveBudget, saveGrowth } from "@/lib/growth/memory";

// Agent life (lib/growth) for the signed-in household member.
//   GET  ?agent=<id>          → the agent's needs, notes, lessons, teammates, skills, log
//   GET  ?budget=1            → the household's daily growth cap and today's spend
//   GET  ?status=1            → every resident agent's needs (for the Sims' need bars)
//   POST { op: "next" }       → the activity the neediest agent should do next (spends nothing)
//   POST { op: "run", agentId, activity, partner? }  → runs it (within the daily cap)
//   POST { op: "visit", agentId, venue, partner? }   → an agent reached a place in the town
//        (apartment, library, gym, coffee, park): runs that place's activity if its need is low
//        → { outcome | null, reason, needs }
//   POST { op: "budget", capUsd }                    → set the cap (the household owner only)
//   POST { op: "lesson", agent, id, action: "approve" | "reject" | "delete" }
//   POST { op: "note", agent, index }                → forget one note

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MIN_CAP = 0.25, MAX_CAP = 10;

async function who(req: NextRequest) {
  return memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
}

export async function GET(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const q = req.nextUrl.searchParams;
  if (q.get("budget")) {
    return NextResponse.json({ ...(await budgetLeft()), min: MIN_CAP, max: MAX_CAP, canEdit: member.id === "owner" });
  }
  if (q.get("status")) {
    const all = await residents(member.id);
    const out = [];
    for (const id of all) { const s = await statusOf(member.id, member.name, id, all); if (s) out.push(s); }
    return NextResponse.json({ agents: out });
  }
  const agentId = q.get("agent") ?? "";
  const c = await charterOf(agentId, member.name);
  if (!c) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
  const g = await loadGrowth(member.id, agentId, c.name);
  const status = await statusOf(member.id, member.name, agentId);
  const rung = (await loadAgents(member.id))[agentId]?.rung ?? c.trustRung;
  return NextResponse.json({ growth: g, needs: status?.needs, backlog: status?.backlog ?? 0, rung, checks: c.checks });
}

export async function POST(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));

  switch (body.op) {
    case "budget": {
      if (member.id !== "owner") return NextResponse.json({ error: "Only the household owner can change the budget." }, { status: 403 });
      const cap = Math.round(Math.min(MAX_CAP, Math.max(MIN_CAP, Number(body.capUsd) || 1)) * 100) / 100;
      const b = await loadBudget();
      b.capUsd = cap;
      await saveBudget(b);
      return NextResponse.json({ ...(await budgetLeft()), min: MIN_CAP, max: MAX_CAP, canEdit: true });
    }
    case "next": {
      const left = await budgetLeft();
      const choice = await choose(member.id, member.name);
      if (!choice) return NextResponse.json({ choice: null, reason: "Everyone's fine for now." });
      if (!choice.free && left.leftUsd < 0.06) return NextResponse.json({ choice: null, reason: "Today's growth budget is spent.", budget: left });
      return NextResponse.json({ choice });
    }
    case "run": {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) return NextResponse.json({ error: "ANTHROPIC_API_KEY is not set on the server." }, { status: 500 });
      const blocked = await spendBlock();
      if (blocked) return NextResponse.json({ outcome: null, reason: blocked });
      const all = await residents(member.id);
      const agentId = String(body.agentId ?? "");
      const activity = body.activity;
      if (!all.includes(agentId) || !["sleep", "study", "play", "huddle"].includes(activity)) return NextResponse.json({ error: "Not one of your agents." }, { status: 400 });
      let partner: string | undefined;
      if (activity === "huddle") {
        partner = String(body.partner ?? "");
        if (!teammatesOf(agentId, all).includes(partner)) return NextResponse.json({ error: "Not a teammate." }, { status: 400 });
      }
      const c = await charterOf(agentId, member.name);
      if (!c) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
      const s = await statusOf(member.id, member.name, agentId, all);
      const choice: Choice = { agentId, name: c.name, activity, partner, free: activity === "sleep" || (activity === "study" && (s?.backlog ?? 0) === 0), need: "" };
      try {
        const outcome = await runActivity(member.id, member.name, choice, new Anthropic({ apiKey }));
        if (!outcome) return NextResponse.json({ outcome: null, reason: "Today's growth budget is spent." });
        const after = await statusOf(member.id, member.name, agentId, all);
        return NextResponse.json({ outcome, needs: after?.needs, budget: await budgetLeft() });
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "The activity failed." }, { status: 502 });
      }
    }
    case "visit": {
      const agentId = String(body.agentId ?? "");
      const { choice, reason } = await visitChoice(member.id, member.name, agentId, String(body.venue ?? ""), body.partner ? String(body.partner) : undefined);
      if (!choice) return NextResponse.json({ outcome: null, reason });
      if (!choice.free) {
        const blocked = await spendBlock();
        if (blocked) return NextResponse.json({ outcome: null, reason: blocked });
      }
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey && !choice.free) return NextResponse.json({ outcome: null, reason: "ANTHROPIC_API_KEY is not set on the server." });
      try {
        const outcome = await runActivity(member.id, member.name, choice, new Anthropic({ apiKey: apiKey ?? "unused" }));
        if (!outcome) return NextResponse.json({ outcome: null, reason: "Today's growth budget is spent." });
        const after = await statusOf(member.id, member.name, agentId);
        return NextResponse.json({ outcome, needs: after?.needs, budget: await budgetLeft() });
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "The activity failed." }, { status: 502 });
      }
    }
    case "lesson":
    case "note": {
      const c = await charterOf(String(body.agent ?? ""), member.name);
      if (!c) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
      const g = await loadGrowth(member.id, c.id, c.name);
      if (body.op === "note") {
        const i = Number(body.index);
        if (!(i >= 0 && i < g.notes.length)) return NextResponse.json({ error: "No such note." }, { status: 404 });
        g.notes.splice(i, 1);
      } else {
        const l = g.lessons.find((x) => x.id === body.id);
        if (!l) return NextResponse.json({ error: "No such lesson." }, { status: 404 });
        if (body.action === "approve") l.state = "applied";
        else if (body.action === "reject") l.state = "rejected";
        else if (body.action === "delete") g.lessons = g.lessons.filter((x) => x.id !== l.id);
        else return NextResponse.json({ error: "Unknown action." }, { status: 400 });
      }
      await saveGrowth(member.id, g);
      return NextResponse.json({ growth: g });
    }
  }
  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
