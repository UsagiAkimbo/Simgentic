// The Rooms district, per household member: the Room Building Starter Kit's save ("AutoSave",
// its own JSON) and who lives in which room. Unity sends both whenever they change
// (rooms.save / rooms.occupants) and gets them back on load (BridgeReceiver.SetRooms).
//   members/<member>/rooms   { save, occupants, updatedAt }   (lib/db.ts)
//
// Hiring an agent adds its default room: templates/rooms/<kind>.json is a kit save holding one
// furnished room. Each kind's room sits on its own spot of the office floor, so the default
// rooms of every kind fit side by side. A template room is skipped if any existing room already
// uses one of its floor tiles (the player built there), and the agent then waits for a room.

import { promises as fs } from "node:fs";
import path from "node:path";
import { safeId, store } from "./db";

export type Occupant = { roomId: string; kind: string };
export type Rooms = { save: string; occupants: Occupant[]; updatedAt: string };

const TEMPLATES = path.join(process.cwd(), "templates", "rooms");
const MAX_SAVE = 4 * 1024 * 1024;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
const key = (member: string) => `members/${safeId(member)}/rooms`;

export async function loadRooms(member: string): Promise<Rooms> {
  const r = await store.get<Partial<Rooms>>(key(member));
  if (!r) return { save: "", occupants: [], updatedAt: "" };
  return { save: String(r.save ?? ""), occupants: Array.isArray(r.occupants) ? r.occupants : [], updatedAt: String(r.updatedAt ?? "") };
}

async function writeRooms(member: string, r: Rooms) {
  r.updatedAt = new Date().toISOString();
  await store.put(key(member), r);
}

export async function storeSave(member: string, save: string) {
  if (save.length > MAX_SAVE) throw new Error("That room layout is too large to store.");
  JSON.parse(save); // must be the kit's JSON
  const r = await loadRooms(member);
  r.save = save;
  await writeRooms(member, r);
}

/** Unity's AssignmentList JSON: { rooms: [{ roomId, kind }] }. */
export async function storeOccupants(member: string, json: string) {
  const parsed = JSON.parse(json);
  const list: Occupant[] = (Array.isArray(parsed?.rooms) ? parsed.rooms : [])
    .filter((o: Occupant) => typeof o?.roomId === "string" && typeof o?.kind === "string")
    .slice(0, 64)
    .map((o: Occupant) => ({ roomId: o.roomId.slice(0, 64), kind: o.kind.slice(0, 40) }));
  const r = await loadRooms(member);
  r.occupants = list;
  await writeRooms(member, r);
}

export const occupantsJson = (o: Occupant[]) => JSON.stringify({ rooms: o });

// ---- Default rooms --------------------------------------------------------------------------

type Entity = Record<string, unknown>;
type KitSave = {
  OfficeDatas?: { OfficeType: unknown; Rooms?: { RoomID: string; RoomType: unknown }[] }[];
  RoomDatas?: (Entity & { RoomID: string; BluePrintFloorEntities?: Entity[] })[];
  FurnitureManagerData?: { OfficeFurnitureEntities?: Entity[] };
};

async function template(kind: string): Promise<KitSave | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(TEMPLATES, `${safe(kind)}.json`), "utf8"));
  } catch {
    return null;
  }
}

export async function hasTemplate(kind: string) {
  return (await template(kind)) !== null;
}

// A floor tile's identity in the kit's save: its grid cell ({ X, Z } in FloorEntity).
function tileKeys(room: { BluePrintFloorEntities?: Entity[] }): Set<string> {
  const keys = new Set<string>();
  for (const fe of room.BluePrintFloorEntities ?? []) {
    if (typeof fe.X === "number" && typeof fe.Z === "number") keys.add(`${fe.X}:${fe.Z}`);
  }
  return keys;
}

/** Add a kind's default room to the save unless it's there already. False if the player built there. */
function addTemplateRoom(save: KitSave, tpl: KitSave): boolean {
  save.OfficeDatas ??= [];
  save.RoomDatas ??= [];
  const room = tpl.RoomDatas![0];
  if (save.RoomDatas.some((r) => r.RoomID === room.RoomID)) return true;
  const taken = new Set<string>();
  for (const r of save.RoomDatas) for (const k of tileKeys(r)) taken.add(k);
  for (const k of tileKeys(room)) if (taken.has(k)) return false;
  save.RoomDatas.push(room);
  for (const office of tpl.OfficeDatas ?? []) {
    const mine = office.Rooms?.filter((x) => x.RoomID === room.RoomID) ?? [];
    if (!mine.length) continue;
    let target = save.OfficeDatas.find((o) => JSON.stringify(o.OfficeType) === JSON.stringify(office.OfficeType));
    if (!target) { target = { ...office, Rooms: [] }; save.OfficeDatas.push(target); }
    target.Rooms ??= [];
    target.Rooms.push(...mine);
  }
  // Office-level furniture (the kit's own, outside rooms) comes from the first save only.
  if (!save.FurnitureManagerData && tpl.FurnitureManagerData) save.FurnitureManagerData = tpl.FurnitureManagerData;
  return true;
}

const emptySave = (): KitSave => ({ OfficeDatas: [], RoomDatas: [], FurnitureManagerData: { OfficeFurnitureEntities: [] } });

/**
 * The building is full from the start: every agent kind has its default room, whether or not
 * it's hired. Unhired agents stand by in theirs, grey (Unity), and use no AI. Adds any default
 * room the save is missing (unless the player built over its spot) and returns which room is
 * whose: { rooms: [{ roomId, kind }] }, the same shape as occupants.
 */
export async function ensureDefaults(member: string, kinds: string[]): Promise<{ rooms: Rooms; defaults: Occupant[] }> {
  const rooms = await loadRooms(member);
  const save: KitSave = rooms.save ? JSON.parse(rooms.save) : emptySave();
  const before = JSON.stringify(save.RoomDatas?.map((r) => r.RoomID) ?? []);
  const defaults: Occupant[] = [];
  for (const kind of kinds) {
    const tpl = await template(kind);
    if (!tpl?.RoomDatas?.length) continue;
    if (addTemplateRoom(save, tpl)) defaults.push({ roomId: tpl.RoomDatas[0].RoomID, kind });
  }
  if (JSON.stringify(save.RoomDatas?.map((r) => r.RoomID) ?? []) !== before) {
    rooms.save = JSON.stringify(save);
    await writeRooms(member, rooms);
  }
  return { rooms, defaults };
}

/**
 * Hire an agent: make sure its default room is in the member's save and move the agent in.
 * Returns what happened, so the host can tell the player.
 */
export async function hire(member: string, kind: string): Promise<{ rooms: Rooms; placed: boolean; roomId?: string; reason?: string }> {
  const rooms = await loadRooms(member);
  const tpl = await template(kind);
  if (!tpl?.RoomDatas?.length) return { rooms, placed: false, reason: "No default room exists for this agent yet." };
  const save: KitSave = rooms.save ? JSON.parse(rooms.save) : emptySave();
  if (!addTemplateRoom(save, tpl)) {
    return { rooms, placed: false, reason: "You've built where this agent's default room goes. Build a room for them and tap it to move them in." };
  }
  const room = tpl.RoomDatas[0];
  rooms.save = JSON.stringify(save);
  rooms.occupants = rooms.occupants.filter((o) => o.roomId !== room.RoomID && o.kind !== kind);
  rooms.occupants.push({ roomId: room.RoomID, kind });
  await writeRooms(member, rooms);
  return { rooms, placed: true, roomId: room.RoomID };
}
