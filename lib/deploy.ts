// Deployable objects: things you buy and place in an agent's room that give that agent a new
// ability. The catalog is templates/objects.json (objects with a "deploy" block); what each
// member has placed is stored under members/<member>/deployed (lib/db.ts).
//
// Only objects whose ability actually works are deployable. The telephone is bought (it gives the
// Secretary a real phone line, lib/phone.ts). Some objects are "included": they come with the
// agent and can't be removed (the Health Aide's and HR's filing cabinets, the Art Director's easel).

import objectsTemplate from "@/templates/objects.json";
import { safeId, store } from "./db";
import { loadRooms } from "./rooms";

export type Deployable = {
  id: string;
  label: string;
  description: string;
  kit: string[];
  deploy: { ability: string; label: string; agents: string[]; about: string; setup: string; kit: string; included?: boolean };
};
export type Placed = { object: string; agent: string; placedAt: string };

const ALL = (objectsTemplate as { objects: (Omit<Deployable, "deploy"> & { deploy?: Deployable["deploy"] })[] }).objects;
const deployables = (): Deployable[] => ALL.filter((o): o is Deployable => Boolean(o.deploy));
/** What can be bought and placed (Buy). Included objects come with their agents instead. */
export const catalog = (): Deployable[] => deployables().filter((o) => !o.deploy.included);
export const deployable = (id: string) => deployables().find((o) => o.id === id) ?? null;

const key = (member: string) => `members/${safeId(member)}/deployed`;

/** Everything in this member's rooms: what they placed, plus what came with their agents. */
export async function placedObjects(member: string): Promise<Placed[]> {
  const bought = (await store.get<{ items: Placed[] }>(key(member)))?.items ?? [];
  const hired = await hiredKinds(member);
  const included = deployables()
    .filter((o) => o.deploy.included)
    .flatMap((o) => o.deploy.agents.filter((a) => hired.includes(a)).map((a) => ({ object: o.id, agent: a, placedAt: "" })));
  return [...bought, ...included];
}
const boughtObjects = async (member: string) => (await store.get<{ items: Placed[] }>(key(member)))?.items ?? [];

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
  if (o.deploy.included) throw new Error(`The ${o.label.toLowerCase()} comes with the agent already.`);
  if (!o.deploy.agents.includes(agent)) throw new Error(`The ${o.label.toLowerCase()} only works for: ${o.deploy.agents.join(", ")}.`);
  if (!(await hiredKinds(member)).includes(agent)) throw new Error("Hire that agent first, so the object has a room to go in.");
  const items = await boughtObjects(member);
  if (!items.some((p) => p.object === object && p.agent === agent)) items.push({ object, agent, placedAt: new Date().toISOString() });
  await store.put(key(member), { items });
  return items;
}

export async function remove(member: string, object: string, agent: string): Promise<Placed[]> {
  if (deployable(object)?.deploy.included) throw new Error("That comes with the agent and stays with them.");
  const items = (await boughtObjects(member)).filter((p) => !(p.object === object && p.agent === agent));
  await store.put(key(member), { items });
  return items;
}
