import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { agencyOf, attachWorkspace, charterOf } from "@/lib/pipeline/charters";
import { loadWorkspaces, online } from "@/lib/runner";
import {
  AUTONOMY, AUTONOMY_LABELS, Autonomy, Goal, agencySettings, allEnded, assignmentBrief, chairOf, goalProgress,
  listGoals, loadGoal, newGoal, planGoal, roundReady, saveGoal, setAgencyAutonomy, setAgencyWorkspace, wrapGoal,
} from "@/lib/pipeline/agency";
import { Pipeline, PipelineEvent } from "@/lib/pipeline/orchestrator";
import { chargeAgent, loadAgents, newTask, saveTask, updateAgent } from "@/lib/pipeline/store";
import { teamContext } from "@/lib/growth/memory";

// The Agency meeting room (lib/pipeline/agency.ts), for the signed-in household member.
//   GET  ?floor=N                         → { agency, autonomy, labels, goals (with progress) }
//   POST { op: "autonomy", floor, autonomy }       the Agency's default
//   POST { op: "link", floor, workspace }          link a project folder the local runner serves
//   POST { op: "goal", floor, goal, choice }       the lead plans; choice: "default" | autonomy
//   POST { op: "confirm" | "cancel", goalId }
//   POST { op: "start", goalId, slot }    → SSE: that assignment's work order (lib/pipeline)
//   POST { op: "wrap", goalId }           → the lead's minutes, once every assignment has ended

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_GOAL = 4000;

async function who(req: NextRequest) {
  return memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
}
function client(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  return apiKey ? new Anthropic({ apiKey }) : null;
}
async function view(g: Goal) {
  return { ...g, progress: await goalProgress(g) };
}

export async function GET(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const floor = Number(req.nextUrl.searchParams.get("floor"));
  const agency = await agencyOf(floor);
  if (!agency) return NextResponse.json({ error: "No Agency on that floor." }, { status: 404 });
  const goals = await Promise.all((await listGoals(member.id, floor)).map(view));
  const settings = await agencySettings(member.id, floor);
  const workspaces = Object.values(await loadWorkspaces()).map((w) => ({ id: w.id, name: w.name, kind: w.kind, online: online(w) }));
  return NextResponse.json({ agency, autonomy: settings.autonomy, workspace: settings.workspace ?? "", workspaces, labels: AUTONOMY_LABELS, goals, owner: member.name });
}

export async function POST(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));

  if (body.op === "autonomy") {
    if (!(AUTONOMY as readonly string[]).includes(body.autonomy)) return NextResponse.json({ error: "Unknown autonomy level." }, { status: 400 });
    if (!(await agencyOf(Number(body.floor)))) return NextResponse.json({ error: "No Agency on that floor." }, { status: 404 });
    await setAgencyAutonomy(member.id, Number(body.floor), body.autonomy as Autonomy);
    return NextResponse.json({ autonomy: body.autonomy });
  }

  if (body.op === "link") {
    if (!(await agencyOf(Number(body.floor)))) return NextResponse.json({ error: "No Agency on that floor." }, { status: 404 });
    const ws = String(body.workspace ?? "");
    if (ws && !(ws in (await loadWorkspaces()))) return NextResponse.json({ error: "Unknown project folder." }, { status: 404 });
    await setAgencyWorkspace(member.id, Number(body.floor), ws);
    return NextResponse.json({ workspace: ws });
  }

  const anthropic = client();
  if (!anthropic) return NextResponse.json({ error: "ANTHROPIC_API_KEY is not set on the server." }, { status: 500 });

  if (body.op === "goal") {
    const floor = Number(body.floor);
    const agency = await agencyOf(floor);
    if (!agency) return NextResponse.json({ error: "No Agency on that floor." }, { status: 404 });
    const text = typeof body.goal === "string" ? body.goal.trim().slice(0, MAX_GOAL) : "";
    if (!text) return NextResponse.json({ error: "Write a goal first." }, { status: 400 });
    const choice = (AUTONOMY as readonly string[]).includes(body.choice) ? (body.choice as Autonomy) : "default";
    const autonomy = choice === "default" ? (await agencySettings(member.id, floor)).autonomy : choice;
    const g = newGoal({ id: crypto.randomUUID(), member: member.id, floor, agency: agency.name, goal: text, choice, autonomy });
    await saveGoal(g);
    try {
      const link = (await agencySettings(member.id, floor)).workspace;
      if (link) agency.workspace = (await loadWorkspaces())[link]?.name;
      await planGoal(g, agency, member.name, anthropic, (ids) => teamContext(member.id, ids));
      g.status = autonomy === "go" ? "working" : "waiting";
    } catch (e) {
      g.status = "failed";
      g.error = e instanceof Error ? e.message : "Planning failed.";
    }
    await saveGoal(g);
    const chair = chairOf(agency);
    if (chair) await chargeAgent(member.id, chair.agentId, 2, g.cost.usd);
    return NextResponse.json({ goal: await view(g) });
  }

  const g = await loadGoal(member.id, String(body.goalId ?? ""));
  if (!g) return NextResponse.json({ error: "No such goal." }, { status: 404 });
  const agency = await agencyOf(g.floor);
  if (!agency) return NextResponse.json({ error: "That Agency no longer exists." }, { status: 404 });

  if (body.op === "confirm" || body.op === "cancel") {
    if (g.status !== "waiting" && !(body.op === "cancel" && g.status === "working")) {
      return NextResponse.json({ error: "This goal isn't waiting for you." }, { status: 409 });
    }
    g.status = body.op === "confirm" ? "working" : "cancelled";
    await saveGoal(g);
    return NextResponse.json({ goal: await view(g) });
  }

  if (body.op === "start") {
    if (g.status !== "working") return NextResponse.json({ error: "This goal isn't under way." }, { status: 409 });
    const a = g.plan?.assignments.find((x) => x.slot === body.slot);
    if (!a) return NextResponse.json({ error: "No such assignment." }, { status: 404 });
    if (a.taskId) return NextResponse.json({ error: "Already started." }, { status: 409 });
    if (!roundReady(g, await goalProgress(g), a.round)) return NextResponse.json({ error: "Earlier rounds haven't finished." }, { status: 409 });
    const found = await charterOf(a.agentId, member.name);
    if (!found) return NextResponse.json({ error: "That agent no longer exists." }, { status: 404 });
    const charter = await attachWorkspace(found, member.id);
    const rung = (await loadAgents(member.id))[a.agentId]?.rung ?? charter.trustRung;
    await updateAgent(member.id, a.agentId, charter.trustRung, (r) => { r.tasks += 1; });
    const task = newTask({
      id: crypto.randomUUID(), agentId: a.agentId, agentName: charter.name, member: member.id,
      brief: await assignmentBrief(g, a), rung, goalId: g.id, autoConfirm: g.autonomy !== "hands-on",
    });
    await saveTask(task);
    a.taskId = task.id;
    await saveGoal(g);
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (e: PipelineEvent | object) => { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { /* client left */ } };
        try {
          send({ type: "task", task });
          await new Pipeline(task, charter, anthropic, member.name, send).run();
        } catch (e) {
          send({ type: "error", error: e instanceof Error ? e.message : "The assignment failed." });
        } finally {
          try { controller.close(); } catch { /* closed */ }
        }
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  if (body.op === "wrap") {
    if (g.status !== "working") return NextResponse.json({ error: "This goal isn't under way." }, { status: 409 });
    if (!allEnded(await goalProgress(g))) return NextResponse.json({ error: "Some assignments are still going." }, { status: 409 });
    g.status = "wrapping";
    await saveGoal(g);
    const before = g.cost.usd;
    try {
      await wrapGoal(g, agency, member.name, anthropic);
      g.status = "done";
    } catch (e) {
      g.status = "working";
      g.error = e instanceof Error ? e.message : "The minutes failed.";
    }
    await saveGoal(g);
    const chair = chairOf(agency);
    if (chair) await chargeAgent(member.id, chair.agentId, 2, g.cost.usd - before);
    return NextResponse.json({ goal: await view(g) });
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
