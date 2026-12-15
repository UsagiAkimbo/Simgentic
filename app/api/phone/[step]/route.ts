// Twilio webhooks for the Secretary's phone line (lib/phone.ts). Public (no password gate),
// but every request must carry a valid X-Twilio-Signature. Steps:
//   POST /api/phone/voice       a call comes in (set as the number's "A call comes in" webhook)
//   POST /api/phone/turn        what the caller just said (each <Gather> posts here)
//   POST /api/phone/dial-done   the put-through to the owner's cell ended
//   POST /api/phone/screen      runs on the owner's cell when it answers: who's calling, press 1
//   POST /api/phone/screen-ok   the owner's key press
//   POST /api/phone/status      call status changes (set as the number's status callback)
//
// Put-through safety: the cell is dialled with the Twilio number as caller ID, so if the cell
// forwards back to Twilio the bounced call is recognised and refused; and the owner must press 1,
// so voicemail or a forward can never swallow the call. Either way the Secretary comes back on the
// line and takes a message.

import { NextRequest } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { agentKind } from "@/lib/agentKinds";
import { AgentState, CallLog, loadState, saveState } from "@/lib/agentStore";
import { isPlaced } from "@/lib/deploy";
import { loadMembers } from "@/lib/household";
import {
  findCall, fromTwilio, gatherDigit, loadLine, memberForNumber, PhoneLine, publicBase, rememberCall, ringCell, say, sayAndListen, twiml,
} from "@/lib/phone";
import { digits10, matchContact, secretaryTurn, TurnResult, verstatNote } from "@/lib/secretary";
import { spendBlock } from "@/lib/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const STEPS = new Set(["voice", "turn", "dial-done", "screen", "screen-ok", "status"]);
const GOODBYE_VOICE = "Polly.Joanna-Generative";
const pretty = (n: string | undefined) => {
  const d = digits10(n);
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : n || "an unknown number";
};

type Ctx = { params: Promise<{ step: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const { step } = await ctx.params;
  if (!STEPS.has(step)) return new Response("Not found", { status: 404 });

  const form = await req.formData();
  const p: Record<string, string> = {};
  form.forEach((v, k) => { if (typeof v === "string") p[k] = v; });
  const base = publicBase(req.headers, req.nextUrl.origin);
  const url = `${base}${req.nextUrl.pathname}${req.nextUrl.search}`;
  if (!fromTwilio(req.headers.get("x-twilio-signature"), url, p)) {
    return new Response("Forbidden", { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const link = (s: string, member: string, callId: string) => `${base}/api/phone/${s}?m=${encodeURIComponent(member)}&c=${encodeURIComponent(callId)}`;
  const kind = agentKind("secretary")!;
  const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }) : null;

  async function context(member: string) {
    const [members, line, st] = await Promise.all([loadMembers(), loadLine(member), loadState(member, kind.id)]);
    const who = members.find((m) => m.id === member);
    return { who: who ? { id: who.id, name: who.name } : null, line, st };
  }

  /** TwiML for what the Secretary decided this turn. */
  function respond(r: TurnResult, call: CallLog, line: PhoneLine, member: string) {
    if (r.action === "put-through" && !r.ended) {
      // Rang once and missed: never ring again on the same call; keep taking the message.
      if (call.putThrough === "missed") { call.action = "continue"; return sayAndListen(r.reply, line.voice, link("turn", member, call.id)); }
      call.putThrough = "ringing";
      return say(r.reply, line.voice) + ringCell(line, link("dial-done", member, call.id), link("screen", member, call.id));
    }
    if (r.ended) return say(r.reply, line.voice) + "<Hangup/>";
    return sayAndListen(r.reply, line.voice, link("turn", member, call.id));
  }

  function endCall(call: CallLog, summary?: string) {
    if (!call.endedAt) call.endedAt = new Date().toISOString();
    if (summary && !call.summary) call.summary = summary;
  }

  // ---- A call comes in -----------------------------------------------------------------------
  if (step === "voice") {
    const member = await memberForNumber(p.To);
    if (!member) return twiml(say("Sorry, this number isn't set up yet. Goodbye.", GOODBYE_VOICE) + "<Hangup/>");
    const { who, line, st } = await context(member);
    if (!who || !line || !(await isPlaced(member, "telephone", kind.id))) {
      return twiml(say("Sorry, this line isn't connected right now. Please call back later.", GOODBYE_VOICE) + "<Hangup/>");
    }
    // A put-through that the owner's cell forwarded straight back: refuse it, so the original
    // call's dial ends and the Secretary takes a message there.
    if (digits10(p.From) === digits10(line.number)) return twiml('<Reject reason="busy"/>');

    const contact = matchContact(st.contacts, p.From);
    const call: CallLog = {
      id: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      callerId: contact ? `${contact.name} (${pretty(p.From)})` : pretty(p.From),
      transcript: [],
      live: true,
      callSid: p.CallSid,
      from: p.From,
      verstat: p.StirVerstat || undefined,
    };
    st.calls.push(call);
    await rememberCall(p.CallSid, member, call.id);

    const blocked = !anthropic ? "no key" : await spendBlock();
    if (blocked) {
      endCall(call, "Missed: the Secretary couldn't answer (budget, credits or setup).");
      call.category = contact ? "contact" : "unknown";
      await saveState(member, kind.id, st);
      return twiml(say(`Hi, you've reached ${who.name}. I'm not able to take messages right now. Please call back later. Goodbye.`, line.voice) + "<Hangup/>");
    }

    const situation =
      `This is a REAL phone call, not practice. Caller ID: ${pretty(p.From)}. ` +
      (contact ? `That number belongs to ${contact.name}${contact.relation ? ` (${contact.relation})` : ""} on ${who.name}'s contact list. ` : "That number is not on the contact list. ") +
      verstatNote(p.StirVerstat) + " " +
      `The caller hears your words spoken by a synthetic voice, so keep each reply to one or two short sentences. ` +
      `When you put someone through, tell them you're connecting them now; ${who.name}'s phone will ring, and if ${who.name} can't answer you'll come back on the line to take a message.`;
    call.situation = situation;

    try {
      const r = await secretaryTurn({ anthropic: anthropic!, member: who, kind, contacts: st.contacts, call, said: "", situation });
      const out = respond(r, call, line, member);
      await saveState(member, kind.id, st);
      return twiml(out);
    } catch {
      endCall(call, "Missed: the Secretary had a problem answering.");
      await saveState(member, kind.id, st);
      return twiml(say(`Hi, you've reached ${who.name}. Sorry, I'm having trouble right now. Please call back later.`, line.voice) + "<Hangup/>");
    }
  }

  // Every later step belongs to a call we know.
  const member = q.get("m") ?? (await findCall(p.CallSid ?? ""))?.member ?? "";
  const callId = q.get("c") ?? (await findCall(p.CallSid ?? ""))?.callId ?? "";
  const { who, line, st } = member ? await context(member) : { who: null, line: null, st: null as AgentState | null };
  const call = st?.calls.find((c) => c.id === callId);
  if (!who || !line || !st || !call) {
    return step === "status" ? new Response(null, { status: 204 }) : twiml("<Hangup/>");
  }
  const situation = call.situation ?? "This is a REAL phone call. Keep replies short.";

  // ---- The caller spoke (or didn't) ----------------------------------------------------------
  if (step === "turn") {
    if (call.endedAt) return twiml("<Hangup/>");
    const said = (p.SpeechResult ?? "").trim().slice(0, 2000);
    if (!said) {
      call.silence = (call.silence ?? 0) + 1;
      if (call.silence >= 2) {
        endCall(call, "The caller didn't say anything.");
        call.category = call.category ?? "unknown";
        await saveState(member, kind.id, st);
        return twiml(say("I can't hear anything, so I'll let you go. Goodbye.", line.voice) + "<Hangup/>");
      }
      await saveState(member, kind.id, st);
      return twiml(sayAndListen("Sorry, I didn't catch that. Could you say it again?", line.voice, link("turn", member, call.id)));
    }
    call.silence = 0;
    const blocked = !anthropic ? "no key" : await spendBlock();
    if (blocked) {
      call.transcript.push({ from: "caller", text: said });
      endCall(call, `Cut short: the Secretary couldn't continue (budget or credits). The caller said: "${said.slice(0, 200)}"`);
      await saveState(member, kind.id, st);
      return twiml(say(`I'm sorry, I can't take a message right now. Please call ${who.name} back later. Goodbye.`, line.voice) + "<Hangup/>");
    }
    try {
      const r = await secretaryTurn({ anthropic: anthropic!, member: who, kind, contacts: st.contacts, call, said, situation });
      const out = respond(r, call, line, member);
      await saveState(member, kind.id, st);
      return twiml(out);
    } catch {
      await saveState(member, kind.id, st);
      return twiml(sayAndListen("Sorry, could you say that again?", line.voice, link("turn", member, call.id)));
    }
  }

  // ---- The put-through ended -----------------------------------------------------------------
  if (step === "dial-done") {
    if (call.putThrough === "accepted") {
      endCall(call, `Put through to ${who.name}.`);
      await saveState(member, kind.id, st);
      return twiml("<Hangup/>");
    }
    call.putThrough = "missed";
    const back = `I'm sorry, ${who.name} can't pick up right now. Can I take a message?`;
    call.transcript.push({ from: "secretary", text: back });
    call.action = "continue";
    await saveState(member, kind.id, st);
    return twiml(sayAndListen(back, line.voice, link("turn", member, call.id)));
  }

  // ---- On the owner's cell: who's calling? ----------------------------------------------------
  if (step === "screen") {
    const name = call.callerName || call.callerId || "someone";
    const about = call.summary ? ` ${call.summary}` : "";
    return twiml(gatherDigit(`Simgentic call from ${name}.${about} Press 1 to take it.`, line.voice, link("screen-ok", member, call.id)));
  }
  if (step === "screen-ok") {
    if ((p.Digits ?? "") === "1") {
      call.putThrough = "accepted";
      await saveState(member, kind.id, st);
      return twiml(""); // nothing more on this leg: the two calls are connected
    }
    return twiml("<Hangup/>");
  }

  // ---- The caller hung up, or the call ended some other way ----------------------------------
  if (step === "status") {
    if (["completed", "busy", "failed", "no-answer", "canceled"].includes(p.CallStatus ?? "") && !call.endedAt) {
      endCall(call, call.putThrough === "accepted" ? `Put through to ${who.name}.` : "The caller hung up.");
      await saveState(member, kind.id, st);
    }
    return new Response(null, { status: 204 });
  }

  return twiml("<Hangup/>");
}
