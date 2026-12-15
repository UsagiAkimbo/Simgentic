// The household's weather: home is set by the owner (a US city, address or ZIP); the current
// conditions come from the National Weather Service (lib/skills.ts) and are cached for 15 minutes.
// Unity shows them when agents look out the window or up at the sky.
//   GET               → { home, now }   (now is null until a home is set)
//   POST { place }    → owner only: set home ("" clears it) → { home, now }

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { store } from "@/lib/db";
import { geocode, loadHome, nwsWeather, WeatherNow } from "@/lib/skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FRESH_MS = 15 * 60 * 1000;

async function current(): Promise<WeatherNow | null> {
  const home = await loadHome();
  if (!home) return null;
  const cached = await store.get<WeatherNow & { key: string }>("weather-now");
  const k = `${home.lat},${home.lon}`;
  if (cached && cached.key === k && Date.now() - Date.parse(cached.at) < FRESH_MS) return cached;
  try {
    const w = await nwsWeather(home.lat, home.lon);
    if (!w.place) w.place = home.place;
    await store.put("weather-now", { ...w, key: k });
    return w;
  } catch {
    return cached && cached.key === k ? cached : null;
  }
}

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  return NextResponse.json({ home: await loadHome(), now: await current() });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  if (member.role !== "owner") return NextResponse.json({ error: "Only the household owner can set home." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const place = String(body.place ?? "").trim();
  if (!place) { await store.del("home"); await store.del("weather-now"); return NextResponse.json({ home: null, now: null }); }
  try {
    const home = await geocode(place);
    if (!home) return NextResponse.json({ error: `Couldn't find "${place}" in the United States.` }, { status: 400 });
    await store.put("home", home);
    await store.del("weather-now");
    return NextResponse.json({ home, now: await current() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't look that up." }, { status: 502 });
  }
}
