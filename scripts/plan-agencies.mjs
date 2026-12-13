#!/usr/bin/env node
// plan-agencies.mjs — staff every floor's Agency from the templates.
//
//   node scripts/plan-agencies.mjs [exportDir] [manifest] [templatesDir]
//   defaults: .data/claude-export  .data/city-manifest.json  templates
//
// For each project (all local, no API calls):
//   1. Function profile. templates/functions.json keywords are matched against the project's
//      name (x3), description and instructions (x2), knowledge doc names (x1), linked chat titles
//      (x1), and lightly against knowledge doc and memory text (x0.15). Names are split on
//      camelCase, underscores and path separators first. Scores are log-damped.
//   2. Industry. Each templates/industries.json firm type scores sum(signal x function score).
//      The best wins; weak evidence falls back to Management Consulting. Confidence is the
//      winner's share of the top two.
//   3. Roster. Lead, researcher, reviewer and archivist come from the industry's roster; the two
//      specialist desks go to the industry's specialists that best match the function profile.
//
// Claude results: .data/agency-classifications.json (from classify-agencies.mjs) supply the
// industry, function profile and specialists when present; keywords are the fallback.
// Precedence for the industry: owner pin > Claude > keywords.
//
// Overrides: .data/agency-overrides.json (private), e.g. { "CITF": "research-lab" }, keyed by
// project name or project id, pins a project to an industry id from templates/industries.json.
//
// Writes .data/agencies.json (full plan) and adds firm + roster to each floor of the manifest.
// Only labels, codes and scores are written: no document or memory text leaves the export.

import fs from "node:fs";
import path from "node:path";
import { zipFor, json } from "./lib/claude-export.mjs";

const exportDir = process.argv[2] ?? ".data/claude-export";
const manifestPath = process.argv[3] ?? ".data/city-manifest.json";
const templatesDir = process.argv[4] ?? "templates";
const outPath = path.join(path.dirname(manifestPath), "agencies.json");

const T = (f) => JSON.parse(fs.readFileSync(path.join(templatesDir, f), "utf8"));
const { functions } = T("functions.json");
const { roles, slots } = T("roles.json");
const { industries, staffingCode } = T("industries.json");
const { skills: skillDefs } = T("skills.json");
const { objects: objectDefs } = T("objects.json");
const skillLabel = new Map(skillDefs.map((k) => [k.id, k.label]));
const roleById = new Map(roles.map((r) => [r.id, r]));

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

// ---- Project text, from the export ------------------------------------------------------------
const projects = new Map();
for (const [name, g] of zipFor(exportDir, "projects")) {
  if (!name.endsWith(".json")) continue;
  const p = json(g);
  projects.set(p.uuid, p);
}
const memoryText = new Map(); // projectId -> concatenated memory text (capped)
const memZip = zipFor(exportDir, "memories");
if (memZip) {
  for (const [name, g] of memZip) {
    if (!name.endsWith("memory_files.json")) continue;
    const data = json(g);
    const files = Array.isArray(data.memory_files) ? data.memory_files : Object.values(data.memory_files ?? {});
    for (const m of files) {
      const hit = /^\/projects\/([0-9a-f-]{36})\//.exec(m.path ?? "");
      if (!hit) continue;
      const prev = memoryText.get(hit[1]) ?? "";
      if (prev.length < 40000) memoryText.set(hit[1], prev + "\n" + String(m.content ?? "").slice(0, 8000));
    }
  }
}
const chatTitles = new Map((manifest.agencies ?? []).map((a) => [a.projectId, a.chats.map((c) => c.title).join("\n")]));

// ---- Matching ---------------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const matchers = functions.map((f) => ({
  id: f.id,
  res: f.keywords.map((k) => new RegExp(`(?<![a-z0-9])${esc(k.toLowerCase())}(?![a-z0-9])`, "g")),
}));
function hits(text, res) {
  let n = 0;
  for (const re of res) n += (text.match(re) ?? []).length;
  return n;
}
function profile(fields) {
  const score = Object.fromEntries(functions.map((f) => [f.id, 0]));
  for (const [text, weight] of fields) {
    if (!text) continue;
    const t = text.toLowerCase();
    for (const m of matchers) {
      const n = hits(t, m.res);
      if (n) score[m.id] += weight * Math.log1p(n);
    }
  }
  return score;
}

// "PalworldServer" -> "Palworld Server", "D:\\Unity Projects\\X_Y" -> "Unity Projects X Y".
const splitName = (n) =>
  String(n ?? "")
    .replace(/[\\/:_\-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");

const cleanName = (n) => {
  const base = n.replace(/^[A-Za-z]:\\.*\\/, "").replace(/[_]+/g, " ").trim();
  return base || n;
};

// ---- Plan ---------------------------------------------------------------------------------------
const fallback = industries.find((i) => i.fallback) ?? industries[industries.length - 1];
const overridesPath = path.join(path.dirname(manifestPath), "agency-overrides.json");
const overrides = fs.existsSync(overridesPath) ? JSON.parse(fs.readFileSync(overridesPath, "utf8")) : {};
const industryById = new Map(industries.map((i) => [i.id, i]));
const classPath = path.join(path.dirname(manifestPath), "agency-classifications.json");
const classified = fs.existsSync(classPath) ? JSON.parse(fs.readFileSync(classPath, "utf8")) : {};
const plans = [];
for (const floor of manifest.tower.floors) {
  const p = projects.get(floor.projectId) ?? {};
  const docs = p.docs ?? [];
  const fields = [
    [splitName(floor.name), 3],
    [p.description, 2],
    [p.prompt_template, 2],
    [docs.map((d) => d.filename).join("\n"), 1],
    [chatTitles.get(floor.projectId), 1],
    [docs.map((d) => String(d.content ?? "").slice(0, 20000)).join("\n"), 0.15],
    [memoryText.get(floor.projectId), 0.15],
  ];
  const fn = profile(fields);

  const ranked = industries
    .map((ind) => ({ ind, s: Object.entries(ind.signals).reduce((a, [k, w]) => a + w * (fn[k] ?? 0), 0) }))
    .sort((a, b) => b.s - a.s);
  const evidence = ranked[0].s;
  const pinned = industryById.get(overrides[floor.projectId] ?? overrides[floor.name]);
  const ai = classified[floor.projectId];
  const aiIndustry = ai ? industryById.get(ai.industryId) : null;
  const chosen = pinned ?? aiIndustry ?? (evidence >= 2 ? ranked[0].ind : fallback);
  const confidence = pinned ? 1 : aiIndustry ? ai.confidence
    : evidence >= 2 ? ranked[0].s / Math.max(1e-6, ranked[0].s + ranked[1].s) : 0;
  const source = pinned ? "pin" : aiIndustry ? "claude" : "keywords";

  const r = chosen.roster;
  const seat = (slot, role, title) => {
    const tpl = roleById.get(role);
    return {
      slot, roleId: role, title: title ?? tpl.title, station: slots[slot].station, onet: tpl.onet ?? "",
      skills: (tpl.skills ?? []).map((k) => skillLabel.get(k) ?? k),
    };
  };
  const aiSpecialists = (ai?.specialists ?? []).filter((id) => roleById.has(id));
  const specialists = aiSpecialists.length
    ? aiSpecialists.map((id) => ({ id, s: 1 }))
    : r.specialists
    .map((id) => ({ id, s: Object.entries(roleById.get(id).functions).reduce((a, [k, w]) => a + w * (fn[k] ?? 0), 0) }))
    .sort((a, b) => b.s - a.s);
  const roster = [
    seat("lead", r.lead.role, r.lead.title),
    seat("researcher", r.researcher.role, r.researcher.title),
    seat("specialist", specialists[0].id),
    seat("specialist2", (specialists[1] ?? specialists[0]).id),
    seat("reviewer", r.reviewer.role, r.reviewer.title),
    seat("archivist", r.archivist.role, r.archivist.title),
  ];

  const topFunctions = ai?.functions?.length
    ? ai.functions.map((f) => ({ id: f.id, score: f.weight }))
    : Object.entries(fn)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, s]) => ({ id, score: Math.round(s * 10) / 10 }));

  plans.push({
    floor: floor.floor,
    projectId: floor.projectId,
    project: floor.name,
    status: floor.active ? "staffed" : "pending",
    pinned: Boolean(pinned),
    source,
    rationale: ai?.rationale ?? "",
    firm: {
      name: chosen.namePattern.replace("{name}", cleanName(floor.name)),
      type: chosen.firmType,
      industryId: chosen.id,
      irs: chosen.irs,
      staffing: staffingCode,
    },
    confidence: Math.round(confidence * 100) / 100,
    topFunctions,
    roster,
  });

  // Manifest: flat fields Unity's JsonUtility can read.
  floor.firm = chosen.namePattern.replace("{name}", cleanName(floor.name));
  floor.firmType = chosen.firmType;
  floor.industryId = chosen.id;
  floor.irsCode = chosen.irs.code;
  floor.roster = roster.map(({ slot, roleId, title, station, skills }) => ({ slot, roleId, title, station, skills }));
}

// What tapping an office object shows, for Unity (templates/objects.json).
manifest.objects = objectDefs.map(({ id, label, scope, opens, description }) => ({ id, label, scope, opens, description }));

fs.writeFileSync(outPath, JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), plans }, null, 2));
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

// ---- Report -----------------------------------------------------------------------------------
const pad = (s, n) => String(s).slice(0, n).padEnd(n);
console.log(`Agencies → ${outPath} (and firm + roster added to ${manifestPath})\n`);
console.log(`${pad("Fl", 3)}${pad("Project", 24)}${pad("Firm type", 34)}${pad("IRS", 7)}${pad("Conf", 5)} Specialists`);
for (const pl of plans) {
  const spec = pl.roster.filter((x) => x.slot.startsWith("specialist")).map((x) => x.title).join(", ");
  console.log(`${pad(pl.floor, 3)}${pad(pl.project, 24)}${pad(pl.firm.type, 34)}${pad(pl.firm.irs.code, 7)}${pad(pl.source === "pin" ? "pin" : pl.status === "pending" ? "--" : pl.source === "claude" ? "AI" + Math.round(pl.confidence * 10) : pl.confidence, 5)} ${spec}`);
}
const byType = {};
for (const pl of plans) byType[pl.firm.type] = (byType[pl.firm.type] ?? 0) + 1;
console.log("\nFirms by type:", Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(" · "));
