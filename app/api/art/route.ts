// The Art Director's easel (lib/art.ts).
//   GET                         → { configured, video, gallery: Generation[] }  (pending ones refreshed)
//   POST { prompt, kind? }      → { generation }   make one yourself (counts toward the budget)

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { hiredKinds } from "@/lib/deploy";
import { artConfigured, artModels, createGeneration, listGenerations } from "@/lib/art";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const m = artModels();
  return NextResponse.json({ configured: artConfigured(), video: Boolean(m.video), imageUsd: m.image.usd, videoUsd: m.video?.usd ?? null, gallery: await listGenerations(member.id) });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  if (!(await hiredKinds(member.id)).includes("art-director")) return NextResponse.json({ error: "Hire the Art Director first." }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  try {
    const g = await createGeneration(member.id, "kind:art-director", "Art Director", String(body.prompt ?? ""), body.kind === "video" ? "video" : "image");
    return NextResponse.json({ generation: g });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't start it." }, { status: 400 });
  }
}
