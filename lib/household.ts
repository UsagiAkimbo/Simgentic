// Household members: the people who share one Simgentic account while it's in testing (you, Dad,
// Mom...). Each member gets their own rooms, agents, contacts, call log and agent memory.
//
// Members live under "household" in lib/db.ts (Postgres when deployed, .data/household.json
// locally), created with defaults on first use:
//   { "members": [ { "id": "owner", "name": "Mr. Pena", "role": "owner" }, ... ] }
// Rename people there. A member may set a 4–8 digit PIN so the others can't open their profile;
// only a salted hash is stored. The member cookie is an HMAC-signed id, keyed by APP_PASSWORD.

import { store } from "./db";
import crypto from "node:crypto";

export type Member = { id: string; name: string; role?: "owner" | "member"; pinHash?: string };
export type PublicMember = { id: string; name: string; role: "owner" | "member"; hasPin: boolean };

export const MEMBER_COOKIE = "sg_member";
const KEY = "household";
const DEFAULT_MEMBERS: Member[] = [
  { id: "owner", name: "Mr. Pena", role: "owner" },
  { id: "dad", name: "Dad", role: "member" },
  { id: "mom", name: "Mom", role: "member" },
];

export const isMemberId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(id);

export async function loadMembers(): Promise<Member[]> {
  const data = await store.get<{ members?: Member[] }>(KEY);
  const members = Array.isArray(data?.members) ? data!.members.filter((m: Member) => isMemberId(m?.id) && typeof m.name === "string") : [];
  if (members.length) return members;
  // first run: defaults
  await saveMembers(DEFAULT_MEMBERS);
  return DEFAULT_MEMBERS;
}

export async function saveMembers(members: Member[]): Promise<void> {
  await store.put(KEY, { members });
}

export function toPublic(m: Member): PublicMember {
  return { id: m.id, name: m.name, role: m.role ?? "member", hasPin: Boolean(m.pinHash) };
}

function secret(): string {
  return process.env.APP_PASSWORD || "simgentic-dev-only";
}

export function hashPin(id: string, pin: string): string {
  return crypto.createHash("sha256").update(`${secret()}|${id}|${pin}`).digest("hex");
}

export function signMember(id: string): string {
  const mac = crypto.createHmac("sha256", secret()).update(`member:${id}`).digest("hex").slice(0, 32);
  return `${id}.${mac}`;
}

export function verifyMemberCookie(value: string | undefined): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  if (!isMemberId(id)) return null;
  const expected = signMember(id);
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? id : null;
}

export async function memberFromCookie(value: string | undefined): Promise<Member | null> {
  const id = verifyMemberCookie(value);
  if (!id) return null;
  return (await loadMembers()).find((m) => m.id === id) ?? null;
}
