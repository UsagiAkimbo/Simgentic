// The Secretary's phone line settings (lib/phone.ts) for the signed-in household member.
//   GET   → { line, placed, managedAvailable, tokenSet, webhooks: { voice, status }, voices, recent }
//   POST  { op: "provision", cell, voice?, ringSeconds? }  → Simgentic rents her a number (the normal way)
//   POST  { op: "settings", cell?, voice?, ringSeconds? }  → change settings, keep the number
//   POST  { op: "own", number, cell, voice?, ringSeconds? } → use your own Twilio number instead
// The webhooks are only needed for "own": what to paste into that number's configuration.

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { isPlaced } from "@/lib/deploy";
import { authTokenSet, loadLine, provisionLine, publicBase, saveLine, VOICES } from "@/lib/phone";
import { numbersConfigured } from "@/lib/twilioNumbers";
import { loadState } from "@/lib/agentStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const base = publicBase(req.headers, req.nextUrl.origin);
  const [line, placed, st] = await Promise.all([loadLine(member.id), isPlaced(member.id, "telephone", "secretary"), loadState(member.id, "secretary")]);
  const live = st.calls.filter((c) => c.live);
  const last = live[live.length - 1];
  return NextResponse.json({
    line, placed, tokenSet: authTokenSet(), managedAvailable: numbersConfigured(),
    webhooks: { voice: `${base}/api/phone/voice`, status: `${base}/api/phone/status` },
    voices: VOICES,
    recent: { calls: live.length, last: last ? { at: last.startedAt, from: last.callerName || last.callerId, summary: last.summary ?? "" } : null },
  });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  if (!(await isPlaced(member.id, "telephone", "secretary"))) return NextResponse.json({ error: "Place a telephone in the Secretary's room first." }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  try {
    if (body.op === "provision") {
      const base = publicBase(req.headers, req.nextUrl.origin);
      return NextResponse.json({ line: await provisionLine(member.id, { cell: body.cell, voice: body.voice, ringSeconds: body.ringSeconds, base }) });
    }
    if (body.op === "settings") {
      const cur = await loadLine(member.id);
      if (!cur) return NextResponse.json({ error: "Get her a number first." }, { status: 400 });
      return NextResponse.json({ line: await saveLine(member.id, { cell: body.cell, voice: body.voice, ringSeconds: body.ringSeconds }) });
    }
    if (body.op !== "own") return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
    const cur = await loadLine(member.id);
    if (cur?.managed) return NextResponse.json({ error: "She already has a number from Simgentic. Remove the telephone first to switch to your own." }, { status: 400 });
    return NextResponse.json({ line: await saveLine(member.id, body) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't save that." }, { status: 400 });
  }
}
