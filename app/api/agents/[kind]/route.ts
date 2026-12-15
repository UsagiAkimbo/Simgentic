import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { DEFAULT_MODEL } from "@/lib/models";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { agentKind, charterFor, publicKind } from "@/lib/agentKinds";
import { AgentState, CallLog, Contact, loadState, saveState } from "@/lib/agentStore";
import { costOf } from "@/lib/pipeline/pricing";
import { recordSpend, spendBlock } from "@/lib/usage";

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
const CALL_ACTIONS = new Set(["continue", "put-through", "take-message", "do-not-call", "end"]);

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

const text = (msg: Anthropic.Message) => msg.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();

function contactsBlock(contacts: Contact[]): string {
  if (!contacts.length) return "Contact list: (empty: nobody is on the ring-through list yet).";
  return "Contact list (ring straight through):\n" + contacts.map((c) => `- ${c.name}${c.relation ? ` (${c.relation})` : ""}${c.phone ? `, ${c.phone}` : ""}`).join("\n");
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
    let system = charterFor(kind, member.name);
    if (kind.id === "secretary") system += "\n\nRight now you are talking with " + member.name + " in the office, not on a call. Answer in plain conversational text, not JSON.\n\n" + contactsBlock(st.contacts);
    st.history.push({ role: "user", content: said });
    try {
      const msg = await anthropic.messages.create({ model: DEFAULT_MODEL, max_tokens: 1500, system, messages: st.history.slice(-30) });
      await recordSpend(member.id, { agentId: `kind:${kind.id}`, agentName: kind.title, activity: "chat", cost: costOf(DEFAULT_MODEL, msg.usage) });
      const reply = text(msg) || "(no reply)";
      st.history.push({ role: "assistant", content: reply });
      await saveState(member.id, kind.id, st);
      return NextResponse.json({ reply });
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
    if (said) call.transcript.push({ from: "caller", text: said });

    // The call so far as a conversation: caller lines are user turns, the Secretary's are assistant turns.
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: `[Incoming call. Caller ID: ${call.callerId}. The line just connected; answer it.]` }];
    for (const t of call.transcript) {
      if (t.from === "secretary") messages.push({ role: "assistant", content: t.text });
      else if (messages[messages.length - 1].role === "user") messages[messages.length - 1] = { role: "user", content: `${messages[messages.length - 1].content}\n${t.text}` };
      else messages.push({ role: "user", content: t.text });
    }
    if (messages[messages.length - 1].role === "assistant") {
      return NextResponse.json({ error: "Waiting for the caller to speak." }, { status: 400 });
    }

    const system = `${charterFor(kind, member.name)}\n\n${contactsBlock(st.contacts)}\n\nThis is a practice call: ${member.name} is role-playing the caller to test you. Treat it exactly like a real call.`;
    try {
      const msg = await anthropic.messages.create({ model: DEFAULT_MODEL, max_tokens: 800, system, messages });
      await recordSpend(member.id, { agentId: `kind:${kind.id}`, agentName: kind.title, activity: "call", cost: costOf(DEFAULT_MODEL, msg.usage) });
      const raw = text(msg);
      let r: Record<string, string> = {};
      const m = raw.match(/\{[\s\S]*\}/);
      try { r = m ? JSON.parse(m[0]) : {}; } catch { r = {}; }
      const reply = (r.reply || raw.replace(/\{[\s\S]*\}/, "").trim() || "Sorry, could you say that again?").slice(0, 1200);
      const action = CALL_ACTIONS.has(r.action) ? r.action : "continue";
      call.transcript.push({ from: "secretary", text: reply });
      if (r.callerName) call.callerName = String(r.callerName).slice(0, 80);
      if (r.callbackNumber) call.callbackNumber = String(r.callbackNumber).slice(0, 32);
      if (r.category) call.category = String(r.category).slice(0, 20);
      if (r.summary) call.summary = String(r.summary).slice(0, 400);
      call.action = action;
      const ended = action !== "continue" || call.transcript.length >= 40;
      if (ended) call.endedAt = new Date().toISOString();
      await saveState(member.id, kind.id, st as AgentState);
      return NextResponse.json({ callId: call.id, reply, action, category: call.category ?? "unknown", callerName: call.callerName ?? "", summary: call.summary ?? "", ended });
    } catch (e) {
      if (said) call.transcript.pop();
      await saveState(member.id, kind.id, st);
      return NextResponse.json({ error: e instanceof Error ? e.message : "The Secretary couldn't answer." }, { status: 502 });
    }
  }

  return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
}
