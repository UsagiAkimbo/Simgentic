// The Secretary's phone line settings (lib/phone.ts) for the signed-in household member.
//   GET   → { line, placed, tokenSet, webhooks: { voice, status }, voices, recent }
//   POST  { number, cell, voice?, ringSeconds? } → { line }
// The webhooks are what to paste into the Twilio number's configuration.

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { isPlaced } from "@/lib/deploy";
import { authTokenSet, loadLine, publicBase, saveLine, VOICES } from "@/lib/phone";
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
    line, placed, tokenSet: authTokenSet(),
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
    return NextResponse.json({ line: await saveLine(member.id, body) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't save that." }, { status: 400 });
  }
}
