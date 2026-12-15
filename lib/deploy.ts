// Deployable objects: things you buy and place in an agent's room that give that agent a new
// ability. The catalog is templates/objects.json (objects with a "deploy" block); what each
// member has placed is stored under members/<member>/deployed (lib/db.ts).
//
// Only objects whose ability actually works are deployable. Today: the telephone, which gives
// the Secretary a real phone line (lib/phone.ts).

import objectsTemplate from "@/templates/objects.json";
import { safeId, store } from "./db";
import { loadRooms } from "./rooms";

export type Deployable = {
  id: string;
  label: string;
  description: string;
  kit: string[];
  deploy: { ability: string; label: string; agents: string[]; about: string; setup: string; kit: string };
};
export type Placed = { object: string; agent: string; placedAt: string };

const ALL = (objectsTemplate as { objects: (Omit<Deployable, "deploy"> & { deploy?: Deployable["deploy"] })[] }).objects;
export const catalog = (): Deployable[] => ALL.filter((o): o is Deployable => Boolean(o.deploy));
export const deployable = (id: string) => catalog().find((o) => o.id === id) ?? null;

const key = (member: string) => `members/${safeId(member)}/deployed`;

export async function placedObjects(member: string): Promise<Placed[]> {
  return (await store.get<{ items: Placed[] }>(key(member)))?.items ?? [];
}

export async function isPlaced(member: string, object: string, agent: string) {
  return (await placedObjects(member)).some((p) => p.object === object && p.agent === agent);
}

/** Which agent kinds this member has hired (they live in a room). */
export async function hiredKinds(member: string): Promise<string[]> {
  return [...new Set((await loadRooms(member)).occupants.map((o) => o.kind))];
}

export async function place(member: string, object: string, agent: string): Promise<Placed[]> {
  const o = deployable(object);
  if (!o) throw new Error("That object can't be placed yet.");
  if (!o.deploy.agents.includes(agent)) throw new Error(`The ${o.label.toLowerCase()} only works for: ${o.deploy.agents.join(", ")}.`);
  if (!(await hiredKinds(member)).includes(agent)) throw new Error("Hire that agent first, so the object has a room to go in.");
  const items = await placedObjects(member);
  if (!items.some((p) => p.object === object && p.agent === agent)) items.push({ object, agent, placedAt: new Date().toISOString() });
  await store.put(key(member), { items });
  return items;
}

export async function remove(member: string, object: string, agent: string): Promise<Placed[]> {
  const items = (await placedObjects(member)).filter((p) => !(p.object === object && p.agent === agent));
  await store.put(key(member), { items });
  return items;
}
