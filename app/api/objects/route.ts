// Deployable objects (lib/deploy.ts) for the signed-in household member.
//   GET                                    → { catalog, placed, hired }
//   POST { op: "place" | "remove", object, agent }  → { placed }
// Removing the telephone also takes the phone line down (lib/phone.ts).

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { catalog, hiredKinds, place, placedObjects, remove } from "@/lib/deploy";
import { removeLine } from "@/lib/phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const [placed, hired] = await Promise.all([placedObjects(member.id), hiredKinds(member.id)]);
  return NextResponse.json({ catalog: catalog(), placed, hired });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const object = String(body.object ?? ""), agent = String(body.agent ?? "");
  try {
    if (body.op === "place") return NextResponse.json({ placed: await place(member.id, object, agent) });
    if (body.op === "remove") {
      // The line first: if Twilio can't take the number back, keep the telephone so it can be retried.
      if (object === "telephone") await removeLine(member.id);
      return NextResponse.json({ placed: await remove(member.id, object, agent) });
    }
    return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't do that." }, { status: 400 });
  }
}
