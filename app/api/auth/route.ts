import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, safeEqual, sha256Hex } from "@/lib/auth";
import { store } from "@/lib/db";

export const runtime = "nodejs";

// Wrong guesses per address: 10 in 15 minutes, then wait. Only a hash of the address is kept.
const MAX_TRIES = 10;
const WINDOW_MS = 15 * 60 * 1000;
type Tries = { count: number; since: number };
async function triesKey(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  return `login-tries/${(await sha256Hex(`${process.env.APP_PASSWORD}|${ip}`)).slice(0, 32)}`;
}

export async function POST(req: NextRequest) {
  const expected = process.env.APP_PASSWORD;
  if (!expected) {
    return NextResponse.json(
      { error: "APP_PASSWORD is not set on the server." },
      { status: 500 }
    );
  }

  const key = await triesKey(req);
  const now = Date.now();
  const saved = await store.get<Tries>(key);
  const tries: Tries = saved && now - saved.since < WINDOW_MS ? saved : { count: 0, since: now };
  if (tries.count >= MAX_TRIES) {
    return NextResponse.json({ error: "Too many tries. Wait 15 minutes, then try again." }, { status: 429 });
  }

  let password: string;
  try {
    const body = (await req.json()) as { password?: unknown };
    if (typeof body.password !== "string") {
      return NextResponse.json(
        { error: "Body must be { password: string }." },
        { status: 400 }
      );
    }
    password = body.password;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!safeEqual(password, expected)) {
    // Dev-only diagnostics — lengths only, no values.
    if (process.env.NODE_ENV !== "production") {
      console.warn(
        `[auth] password mismatch. submitted.length=${password.length} expected.length=${expected.length}`
      );
    }
    await store.put(key, { count: tries.count + 1, since: tries.since });
    return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
  }
  if (saved) await store.del(key);

  const value = await sha256Hex(expected);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
  return res;
}

/** Sign out of the site on this device. */
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}
