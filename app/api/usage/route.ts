// Usage & credits (lib/usage.ts) for the signed-in household member.
//   GET  ?month=YYYY-MM   → funds (budget, spend, credits), the month's usage by person, agent,
//                           activity and day. Everyone sees the household total and their own
//                           detail; the owner sees everyone's.
//   POST { monthlyBudgetUsd?, stopAtBudget?, creditsUsd? }   → owner only. creditsUsd null clears it.

import { NextRequest, NextResponse } from "next/server";
import { MEMBER_COOKIE, memberFromCookie } from "@/lib/household";
import { ACTIVITY_LABELS, BUDGET_MAX, BUDGET_MIN, funds, householdMonth, monthOf, saveBilling } from "@/lib/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function GET(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  const q = req.nextUrl.searchParams.get("month") ?? "";
  const month = MONTH.test(q) ? q : monthOf();
  const owner = member.role === "owner";
  const h = await householdMonth(month);
  return NextResponse.json({
    funds: await funds(),
    month,
    householdUsd: h.totalUsd,
    members: h.members
      .filter((m) => owner || m.id === member.id)
      .map((m) => ({ id: m.id, name: m.name, usage: m.usage })),
    activityLabels: ACTIVITY_LABELS,
    canEdit: owner,
    limits: { min: BUDGET_MIN, max: BUDGET_MAX },
  });
}

export async function POST(req: NextRequest) {
  const member = await memberFromCookie(req.cookies.get(MEMBER_COOKIE)?.value);
  if (!member) return NextResponse.json({ error: "Choose who's playing first." }, { status: 401 });
  if (member.role !== "owner") return NextResponse.json({ error: "Only the household owner can change the budget or credits." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  try {
    await saveBilling({
      monthlyBudgetUsd: body.monthlyBudgetUsd === undefined ? undefined : Number(body.monthlyBudgetUsd),
      stopAtBudget: typeof body.stopAtBudget === "boolean" ? body.stopAtBudget : undefined,
      creditsUsd: body.creditsUsd === null ? null : body.creditsUsd === undefined ? undefined : Number(body.creditsUsd),
    });
    return NextResponse.json({ funds: await funds() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't save that." }, { status: 400 });
  }
}
