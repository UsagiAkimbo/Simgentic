import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { allKinds, publicKind } from "@/lib/agentKinds";
import { ensureDefaults, hasTemplate, hire, occupantsJson, storeOccupants, storeSave } from "@/lib/rooms";

// The signed-in member's Rooms district (lib/rooms.ts).
//   GET                                  → { member, save, occupants (Unity JSON), defaults (Unity JSON: every
//                                           kind's default room, hired or not), kinds: [...public kind, hired, hasRoom] }
//   POST { op: "save", save }            ← Unity's kit save after every build
//   POST { op: "occupants", occupants }  ← Unity's { rooms: [{ roomId, kind }] }
//   POST { op: "hire", kind }            → adds the kind's default room and moves the agent in

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function who(req: NextRequest) {
  return memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
}

async function payload(memberId: string) {
  const { rooms: r, defaults } = await ensureDefaults(memberId, allKinds().map((k) => k.id));
  const hired = new Set(r.occupants.map((o) => o.kind));
  const kinds = await Promise.all(allKinds().map(async (k) => ({ ...publicKind(k), hired: hired.has(k.id), hasRoom: await hasTemplate(k.id) })));
  return { member: memberId, save: r.save, occupants: occupantsJson(r.occupants), defaults: occupantsJson(defaults), kinds };
}

export async function GET(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  return NextResponse.json(await payload(member.id));
}

export async function POST(req: NextRequest) {
  const member = await who(req);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  try {
    switch (body.op) {
      case "save":
        if (typeof body.save !== "string") throw new Error("No save.");
        await storeSave(member.id, body.save);
        return NextResponse.json({ ok: true });
      case "occupants":
        if (typeof body.occupants !== "string") throw new Error("No occupants.");
        await storeOccupants(member.id, body.occupants);
        return NextResponse.json({ ok: true });
      case "hire": {
        const kind = allKinds().find((k) => k.id === body.kind);
        if (!kind) return NextResponse.json({ error: "Unknown agent type." }, { status: 404 });
        const r = await hire(member.id, kind.id);
        return NextResponse.json({ ...(await payload(member.id)), placed: r.placed, reason: r.reason ?? "", title: kind.title });
      }
      default:
        return NextResponse.json({ error: "Unknown operation." }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't store that." }, { status: 400 });
  }
}
