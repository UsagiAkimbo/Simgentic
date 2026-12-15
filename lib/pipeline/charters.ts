// Charters: who an agent is and what its work must pass. Built on the server from
//   kind:<agent kind>        a single-function agent in a room (templates/agents.json)
//   seat:<floor>:<slot>      an Agency coworker on a tower floor (the city manifest)
//   site:<site id>           a Claude Code job site's foreman (the city manifest)
// plus a method pack from templates/charters.json. The role prompt and methods stay server-side;
// publicCharter() is what the browser sees.

import { promises as fs } from "node:fs";
import { agenciesEnabled } from "../edition";
import { SkillSet, skillsForKind } from "../skills";
import path from "node:path";
import packs from "@/templates/charters.json";
import { agentKind, charterFor } from "@/lib/agentKinds";
import { DEFAULT_MODEL, resolveModel } from "@/lib/models";
import { ToolName, TOOL_NAMES } from "./tools";

export type Path = "auto" | "light" | "full";
export type Charter = {
  id: string;
  name: string;
  title: string;
  specialty: string;
  model: string;
  rolePrompt: string;
  methods: string[];
  checks: string[];
  tools: ToolName[];
  /** Data skills on top of the tools (lib/skills.ts): weather for all, plus the kind's own. */
  skills: SkillSet[];
  trustRung: number; // the rung a new agent starts on
  judge: { provider: string; model: string };
  path: Path;
  maxRetries: number;
};

type Pack = { specialty: string; methods: string[]; checks: string[]; tools: string[]; path?: string };
const P = packs as unknown as {
  defaults: { model: string; judge: { provider: string; model: string }; trustRung: number; path: string; maxRetries: number };
  commonChecks: string[];
  packs: Record<string, Pack>;
};

const MANIFEST = path.join(process.cwd(), ".data", "city-manifest.json");
type Seat = { slot: string; roleId?: string; title?: string; skills?: string[] };
type Floor = { floor: number; name: string; firm?: string; firmType?: string; industryId?: string; roster?: Seat[] };
type Site = { id: string; name: string; topic?: string; foreman?: string };
type Manifest = { tower?: { floors?: Floor[] }; construction?: { sites?: Site[] } };

async function manifest(): Promise<Manifest> {
  try {
    return JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  } catch {
    return {};
  }
}

function build(id: string, name: string, title: string, rolePrompt: string, packId: string, owner: string): Charter {
  const pack = P.packs[packId];
  const fill = (s: string) => s.replaceAll("{owner}", owner);
  const model = resolveModel(P.defaults.model)?.id ?? DEFAULT_MODEL;
  return {
    id,
    name,
    title,
    specialty: pack.specialty,
    model,
    rolePrompt: fill(rolePrompt),
    methods: pack.methods.map(fill),
    checks: [...P.commonChecks, ...pack.checks].map(fill),
    tools: pack.tools.filter((t): t is ToolName => (TOOL_NAMES as readonly string[]).includes(t)),
    skills: skillsForKind(packId),
    trustRung: P.defaults.trustRung,
    judge: P.defaults.judge,
    path: (pack.path ?? P.defaults.path) as Path,
    maxRetries: P.defaults.maxRetries,
  };
}

/** The charter for an agent id, or null if no such agent exists for this household. */
export async function charterOf(agentId: string, owner: string): Promise<Charter | null> {
  const [scheme, ...rest] = agentId.split(":");
  // The website has single agents only; Agency seats and job sites live in the desktop app.
  if (scheme !== "kind" && !agenciesEnabled()) return null;
  if (scheme === "kind") {
    const k = agentKind(rest[0]);
    if (!k || !P.packs[k.id]) return null;
    return build(agentId, k.title, k.title, charterFor(k, owner), k.id, owner);
  }
  const m = await manifest();
  if (scheme === "seat") {
    const floor = m.tower?.floors?.find((f) => String(f.floor) === rest[0]);
    const seat = floor?.roster?.find((s) => s.slot === rest[1]);
    if (!floor || !seat) return null;
    const title = seat.title ?? "Consultant";
    const firm = floor.firm ?? `${floor.name} Agency`;
    const role =
      `You are the ${title} at ${firm}` +
      (floor.firmType ? `, a ${floor.firmType}` : "") +
      `. Your client is ${owner}, and your engagement is the "${floor.name}" project. ` +
      (seat.skills?.length ? `Your skills: ${seat.skills.join(", ")}. ` : "") +
      "Work like a seasoned professional in this role: practical, organised, and honest about what you don't know.";
    return build(agentId, `${floor.name} ${title}`, title, role, "agency", owner);
  }
  if (scheme === "site") {
    const site = m.construction?.sites?.find((s) => s.id === rest[0]);
    if (!site) return null;
    const role =
      `You are the foreman of the "${site.name}" job site: a Claude Code project of ${owner}'s` +
      (site.topic ? ` (${site.topic})` : "") +
      ". You turn " + owner + "'s requests into work orders: briefs precise enough that a Claude Code session can carry them out alone. " +
      "You don't write the code yourself; you scope it, set acceptance criteria and guard what must not be touched.";
    return build(agentId, site.foreman || `${site.name} foreman`, "Foreman", role, "foreman", owner);
  }
  return null;
}

export type AgencyInfo = {
  floor: number;
  name: string;
  firm: string;
  firmType: string;
  roster: { slot: string; title: string; agentId: string; skills: string[] }[];
};

/** A tower floor's Agency: the project and its seated agents. */
export async function agencyOf(floor: number): Promise<AgencyInfo | null> {
  const f = (await manifest()).tower?.floors?.find((x) => x.floor === floor);
  if (!f) return null;
  return {
    floor: f.floor,
    name: f.name,
    firm: f.firm ?? `${f.name} Agency`,
    firmType: f.firmType ?? "",
    roster: (f.roster ?? []).map((s) => ({ slot: s.slot, title: s.title ?? s.slot, agentId: `seat:${f.floor}:${s.slot}`, skills: s.skills ?? [] })),
  };
}

/** What the browser may see: no role prompt, no methods. */
export function publicCharter(c: Charter) {
  return {
    id: c.id,
    name: c.name,
    title: c.title,
    specialty: c.specialty,
    model: c.model,
    checks: c.checks,
    tools: c.tools,
    judge: c.judge,
    path: c.path,
  };
}
