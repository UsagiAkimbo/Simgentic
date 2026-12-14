import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { attachWorkspace, charterOf, publicCharter } from "@/lib/pipeline/charters";
import { Decision, Pipeline, PipelineEvent } from "@/lib/pipeline/orchestrator";
import { agentRecord, listTasks, loadAgents, loadTask, monthSpend, newTask, saveTask, updateAgent } from "@/lib/pipeline/store";
import { DOORS, TOOL_LABELS } from "@/lib/pipeline/tools";

// Work orders: the agent pipeline (lib/pipeline) for the signed-in household member.
//   GET  ?agent=<id>                    → { agent (public charter + doors), record, tasks }
//   GET  ?funds=1                       → { spentUsd, budgetUsd }   pipeline spend this month
//   POST { op: "create", agent, brief } → SSE: stage events, then the task
//   POST { op: "decide", taskId, action, text?, ids? }
//                                       → SSE, after the owner's decision (see Decision)
//   POST { op: "rung", agent, rung }    → { record }   promote or demote on the trust ladder
// Agent ids: kind:<agent kind> | seat:<floor>:<slot> | site:<site id> (lib/pipeline/charters.ts).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // a full pipeline (build + review + a retry) can take minutes

const MAX_BRIEF = 4000;
const BUDGET_USD = 50; // matches the closed-beta cap per linked user
const ACTIONS = new Set(["confirm", "correct", "proceed", "revise", "approve", "reject", "accept", "retry", "cancel", "resume"]);

async function who(req: NextRequest) {
  return memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
}

function client(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  return apiKey ? new Anthropic({ apiKey }) : null;
}

function stream(work: (send: (e: PipelineEvent | { type: "error"; error: string }) => void) => Promise<void>) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const send = (e: object) => {
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { /* client left; keep working */ }
      };
      try { await work(send); }
      catch (e) { send({ type: "error", error: e instanceof Error ? e.message : "The work order failed." }); }
      finally { try { controller.close(); } catch { /* closed */ } }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

export async function GET(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const q = req.nextUrl.searchParams;
  if (q.get("funds")) {
    return NextResponse.json({ spentUsd: Math.round((await monthSpend(member.id)) * 10000) / 10000, budgetUsd: BUDGET_USD });
  }
  const agentId = q.get("agent") ?? "";
  const found = await charterOf(agentId, member.name);
  if (!found) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
  const charter = await attachWorkspace(found, member.id);
  const record = await agentRecord(member.id, agentId, charter.trustRung);
  return NextResponse.json({
    agent: { ...publicCharter(charter), workspace: charter.workspace ?? null, tools: charter.tools.map((t) => ({ name: t, label: TOOL_LABELS[t], door: DOORS[t] })) },
    record,
    owner: member.name,
    tasks: await listTasks(member.id, agentId, 20),
  });
}

export async function POST(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));

  if (body.op === "rung") {
    const charter = await charterOf(String(body.agent ?? ""), member.name);
    if (!charter) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
    const rung = Number(body.rung);
    if (![1, 2, 3].includes(rung)) return NextResponse.json({ error: "Rungs are 1, 2 and 3." }, { status: 400 });
    const record = await updateAgent(member.id, charter.id, charter.trustRung, (r) => { r.rung = rung; r.promotedAt = new Date().toISOString(); });
    return NextResponse.json({ record });
  }

  const anthropic = client();
  if (!anthropic) return NextResponse.json({ error: "ANTHROPIC_API_KEY is not set on the server." }, { status: 500 });

  if (body.op === "create") {
    const found = await charterOf(String(body.agent ?? ""), member.name);
    if (!found) return NextResponse.json({ error: "Unknown agent." }, { status: 404 });
    const charter = await attachWorkspace(found, member.id);
    const brief = typeof body.brief === "string" ? body.brief.trim().slice(0, MAX_BRIEF) : "";
    if (!brief) return NextResponse.json({ error: "Write a brief first." }, { status: 400 });
    const record = await updateAgent(member.id, charter.id, charter.trustRung, (r) => { r.tasks += 1; });
    const task = newTask({ id: crypto.randomUUID(), agentId: charter.id, agentName: charter.name, member: member.id, brief, rung: record.rung });
    await saveTask(task);
    return stream(async (send) => {
      send({ type: "task", task });
      await new Pipeline(task, charter, anthropic, member.name, send).run();
    });
  }

  if (body.op === "decide") {
    const task = await loadTask(member.id, String(body.taskId ?? ""));
    if (!task) return NextResponse.json({ error: "No such work order." }, { status: 404 });
    if (!ACTIONS.has(body.action)) return NextResponse.json({ error: "Unknown decision." }, { status: 400 });
    const found = await charterOf(task.agentId, member.name);
    if (!found) return NextResponse.json({ error: "That agent no longer exists." }, { status: 404 });
    const charter = await attachWorkspace(found, member.id);
    // The rung in force is the agent's current one, so a promotion applies to waiting work too.
    task.rung = (await loadAgents(member.id))[task.agentId]?.rung ?? task.rung;
    const decision = {
      action: body.action,
      text: typeof body.text === "string" ? body.text : "",
      ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined,
    } as Decision;
    return stream(async (send) => {
      await new Pipeline(task, charter, anthropic, member.name, send).decide(decision);
    });
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
