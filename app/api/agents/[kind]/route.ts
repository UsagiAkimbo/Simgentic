import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { DEFAULT_MODEL } from "@/lib/models";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { agentKind, charterFor, publicKind } from "@/lib/agentKinds";
import { AgentState, CallLog, loadState, saveState } from "@/lib/agentStore";
import { recordSpend, spendBlock } from "@/lib/usage";
import { contactsBlock, secretaryTurn } from "@/lib/secretary";
import { replyWithWeb, WEB_GUIDANCE } from "@/lib/webTools";
import { runSkill, skillGuidance, skillsForKind, skillToolsFor } from "@/lib/skills";

// Single-function agents (templates/agents.json) for the signed-in household member.
//   GET                                   → { agent, contacts, calls, history }
//   POST { op: "talk", text }             → { reply }      (the agent remembers the conversation)
//   POST { op: "call", callId?, text?, callerId? }
//                                         → Secretary practice call, one caller turn at a time:
//                                           { callId, reply, action, category, callerName, summary, ended }
//                                           No text starts the call (the Secretary answers).
//   POST { op: "contacts", contacts }     → save the ring-through list (Secretary)
//   POST { op: "forget" }                 → clear the agent's conversation memory

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TEXT = 4000;

type Ctx = { params: Promise<{ kind: string }> };

async function setup(req: NextRequest, ctx: Ctx) {
  const { kind: kindId } = await ctx.params;
  const kind = agentKind(kindId);
  if (!kind) return { error: NextResponse.json({ error: "Unknown agent." }, { status: 404 }) };
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return { error: NextResponse.json({ error: "Choose who's playing first." }, { status: 401 }) };
  return { kind, member };
}

function client(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  return apiKey ? new Anthropic({ apiKey }) : null;
}



export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await setup(req, ctx);
  if ("error" in s) return s.error;
  const st = await loadState(s.member.id, s.kind.id);
  return NextResponse.json({
    agent: publicKind(s.kind),
    owner: s.member.name,
    contacts: st.contacts,
    calls: [...st.calls].reverse().slice(0, 50),
    history: st.history.slice(-30),
  });
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await setup(req, ctx);
  if ("error" in s) return s.error;
  const { kind, member } = s;
  const body = await req.json().catch(() => ({}));
  const st = await loadState(member.id, kind.id);

  if (body.op === "contacts") {
    const raw: unknown[] = Array.isArray(body.contacts) ? body.contacts.slice(0, 200) : [];
    st.contacts = raw
      .map((c) => c as Record<string, unknown>)
      .filter((c) => typeof c.name === "string" && c.name.trim())
      .map((c) => ({
        name: String(c.name).trim().slice(0, 80),
        phone: typeof c.phone === "string" ? c.phone.trim().slice(0, 32) : undefined,
        relation: typeof c.relation === "string" ? c.relation.trim().slice(0, 40) : undefined,
      }));
    await saveState(member.id, kind.id, st);
    return NextResponse.json({ contacts: st.contacts });
  }

  if (body.op === "forget") {
    st.history = [];
    await saveState(member.id, kind.id, st);
    return NextResponse.json({ ok: true });
  }

  const anthropic = client();
  if (!anthropic) return NextResponse.json({ error: "ANTHROPIC_API_KEY is not set on the server." }, { status: 500 });

  if (body.op === "talk" || body.op === "call") {
    const blocked = await spendBlock();
    if (blocked) return NextResponse.json({ error: blocked }, { status: 402 });
  }

  if (body.op === "talk") {
    const said = typeof body.text === "string" ? body.text.trim().slice(0, MAX_TEXT) : "";
    if (!said) return NextResponse.json({ error: "Say something first." }, { status: 400 });
    const sets = skillsForKind(kind.id);
    let system = `${charterFor(kind, member.name)}\n\n${WEB_GUIDANCE}\n${skillGuidance(sets)}`;
    if (kind.id === "secretary") system += "\n\nRight now you are talking with " + member.name + " in the office, not on a call. Answer in plain conversational text, not JSON.\n\n" + contactsBlock(st.contacts);
    st.history.push({ role: "user", content: said });
    try {
      const agentId = `kind:${kind.id}`;
      const r = await replyWithWeb(anthropic, { model: DEFAULT_MODEL, max_tokens: 1500, system, messages: st.history.slice(-30) }, {
        tools: skillToolsFor(sets).map((t) => t.def),
        run: async (name, input) => (await runSkill(name, input, { member: member.id, agentId })) ?? `Unknown tool ${name}.`,
      });
      await recordSpend(member.id, { agentId: `kind:${kind.id}`, agentName: kind.title, activity: "chat", cost: r.cost });
      const reply = r.text || "(no reply)";
      st.history.push({ role: "assistant", content: reply });
      await saveState(member.id, kind.id, st);
      return NextResponse.json({ reply, sources: r.sources, used: r.used });
    } catch (e) {
      st.history.pop();
      return NextResponse.json({ error: e instanceof Error ? e.message : "The agent couldn't answer." }, { status: 502 });
    }
  }

  if (body.op === "call") {
    if (kind.id !== "secretary") return NextResponse.json({ error: "Only the Secretary takes calls." }, { status: 400 });
    let call: CallLog | undefined = typeof body.callId === "string" ? st.calls.find((c) => c.id === body.callId && !c.endedAt) : undefined;
    if (!call) {
      call = {
        id: crypto.randomUUID(),
        startedAt: new Date().toISOString(),
        callerId: typeof body.callerId === "string" && body.callerId.trim() ? body.callerId.trim().slice(0, 32) : "Unknown number",
        transcript: [],
      };
      st.calls.push(call);
    }
    const said = typeof body.text === "string" ? body.text.trim().slice(0, MAX_TEXT) : "";
    if (!said && call.transcript.length && call.transcript[call.transcript.length - 1].from === "secretary") {
      return NextResponse.json({ error: "Waiting for the caller to speak." }, { status: 400 });
    }
    try {
      const r = await secretaryTurn({
        anthropic, member, kind, contacts: st.contacts, call, said,
        situation: `This is a practice call: ${member.name} is role-playing the caller to test you. Treat it exactly like a real call.`,
      });
      // In practice nothing is dialled, so putting the caller through ends the call too.
      const ended = r.ended || r.action === "put-through";
      if (ended && !call.endedAt) call.endedAt = new Date().toISOString();
      await saveState(member.id, kind.id, st as AgentState);
      return NextResponse.json({ callId: call.id, reply: r.reply, action: r.action, category: r.category, callerName: r.callerName, summary: r.summary, ended });
    } catch (e) {
      await saveState(member.id, kind.id, st);
      return NextResponse.json({ error: e instanceof Error ? e.message : "The Secretary couldn't answer." }, { status: 502 });
    }
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
