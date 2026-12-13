import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, hashPin, isMemberId, loadMembers, memberFromCookie, saveMembers, signMember, toPublic } from "@/lib/household";

// Household members (lib/household.ts): who's playing. Behind the site password like every route.
//   GET     → { members, current }
//   POST    { id, pin? }     → switch to that member (PIN required if they set one)
//   PUT     { pin }          → set or clear (empty) the current member's PIN
//   DELETE                   → sign the member out (the site password stays)

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookieOptions = { httpOnly: true, sameSite: "lax" as const, path: "/", secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 30 };

export async function GET(req: NextRequest) {
  const members = await loadMembers();
  const current = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  return NextResponse.json({ members: members.map(toPublic), current: current ? toPublic(current) : null });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (!isMemberId(body.id)) return NextResponse.json({ error: "Unknown member." }, { status: 400 });
  const member = (await loadMembers()).find((m) => m.id === body.id);
  if (!member) return NextResponse.json({ error: "Unknown member." }, { status: 404 });
  if (member.pinHash && (typeof body.pin !== "string" || hashPin(member.id, body.pin) !== member.pinHash)) {
    return NextResponse.json({ error: "That PIN doesn't match." }, { status: 401 });
  }
  const res = NextResponse.json({ current: toPublic(member) });
  res.cookies.set(MEMBER_COOKIE, signMember(member.id), cookieOptions);
  return res;
}

export async function PUT(req: NextRequest) {
  const me = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  if (pin && !/^\d{4,8}$/.test(pin)) return NextResponse.json({ error: "Use 4 to 8 digits." }, { status: 400 });
  const members = await loadMembers();
  const m = members.find((x) => x.id === me.id)!;
  if (pin) m.pinHash = hashPin(m.id, pin);
  else delete m.pinHash;
  await saveMembers(members);
  return NextResponse.json({ current: toPublic(m) });
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(MEMBER_COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return res;
}
