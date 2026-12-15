// An agent's skill tools as drawers the household can use directly (lib/skills.ts): the Health
// Aide's and HR's filing cabinets. Same tools the agent uses, no Claude cost.
//   GET  ?agent=<kind>                         → { drawers: [{ name, label, description, field }], credits }
//   POST { agent: <kind>, tool, input }         → { text }

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { hiredKinds } from "@/lib/deploy";
import { ONET_CREDIT, runSkill, skillsForKind, skillToolsFor } from "@/lib/skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const drawersFor = (kind: string) =>
  skillToolsFor(skillsForKind(kind))
    .filter((t) => t.set !== "art" && t.set !== "weather") // art has the easel; weather lives in the sky
    .map((t) => {
      const props = (t.def.input_schema as { properties?: Record<string, { description?: string }> }).properties ?? {};
      const field = Object.keys(props)[0] ?? null;
      return { name: t.def.name, label: t.label, description: t.def.description ?? "", field, set: t.set };
    });

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const kind = req.nextUrl.searchParams.get("agent") ?? "";
  const drawers = drawersFor(kind);
  return NextResponse.json({
    drawers,
    credits: drawers.some((d) => d.set === "occupations") ? ONET_CREDIT : drawers.some((d) => d.set === "medications") ? "Medication data from the National Library of Medicine (RxNorm) and the FDA (openFDA). Not medical advice." : "",
  });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const kind = String(body.agent ?? ""), tool = String(body.tool ?? "");
  if (!(await hiredKinds(member.id)).includes(kind)) return NextResponse.json({ error: "Hire that agent first." }, { status: 400 });
  if (!drawersFor(kind).some((d) => d.name === tool)) return NextResponse.json({ error: "That drawer isn't in this cabinet." }, { status: 400 });
  const input = body.input && typeof body.input === "object" ? (body.input as Record<string, unknown>) : {};
  const text = await runSkill(tool, input, { member: member.id, agentId: `kind:${kind}` });
  return NextResponse.json({ text: text ?? "Nothing came back." });
}
