// An agent's file box (documents its work orders saved with save_to_files), newest first.
//   GET ?agent=<kind>  → { files: [{ name, savedAt, content }] }

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { BoxFile, fileBox } from "@/lib/pipeline/tools";
import { store } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const kind = (req.nextUrl.searchParams.get("agent") ?? "").replace(/[^a-z-]/g, "");
  if (!kind) return NextResponse.json({ files: [] });
  const files = (await store.list<BoxFile>(`${fileBox(member.id, `kind:${kind}`)}/`)).map((e) => e.value);
  files.sort((a, b) => (b.savedAt ?? "").localeCompare(a.savedAt ?? ""));
  return NextResponse.json({ files: files.slice(0, 50) });
}
