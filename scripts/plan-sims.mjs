#!/usr/bin/env node
// plan-sims.mjs — the Sims layer's numbers: needs, moods, traits, venues, household funds.
//
//   node scripts/plan-sims.mjs [manifest] [templatesDir]
//   defaults: .data/city-manifest.json  templates
//
// Run after plan-agencies.mjs (npm run city:plan runs both). All local, no API calls.
// Adds to the manifest (flat fields for Unity's JsonUtility):
//   household             funds (budget; spend arrives with linked billing), default autonomy
//   catalog               traits, venues, skills (Buy mode), trust rungs, need labels
//   tower.floors[].needs  Agency needs (templates/needs.json agentNeeds), mood, trust rung
//   commerce.coworkers[]  venue, traits, nickname, occupation, topic (Claude's casting from
//                         .data/coworker-classifications.json, else a local fallback), needs,
//                         mood, friendship
// Only labels and numbers are written: no message text leaves the export.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const manifestPath = process.argv[2] ?? ".data/city-manifest.json";
const templatesDir = process.argv[3] ?? "templates";
const T = (f) => JSON.parse(fs.readFileSync(path.join(templatesDir, f), "utf8"));
const { venues } = T("venues.json");
const { traits } = T("traits.json");
const needs = T("needs.json");
const { skills } = T("skills.json");
const { agents: agentKinds } = T("agents.json");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const castPath = path.join(path.dirname(manifestPath), "coworker-classifications.json");
const cast = fs.existsSync(castPath) ? JSON.parse(fs.readFileSync(castPath, "utf8")) : {};

const now = Date.now();
const days = (iso) => (iso ? Math.max(0, (now - Date.parse(iso)) / 86400000) : 999);
const clamp = (x) => Math.max(0, Math.min(1, x));
const r2 = (x) => Math.round(clamp(x) * 100) / 100;
const hash = (s) => parseInt(crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 8), 16);
const label = (list, id) => list.find((n) => n.id === id)?.label ?? id;

// ---- Household --------------------------------------------------------------------------------
// spentUsd is -1 until linked billing reports real spend (the host can push it live).
const prevHousehold = manifest.household ?? {};
manifest.household = {
  name: needs.household.name,
  budgetUsd: needs.household.budgetUsd,
  spentUsd: typeof prevHousehold.spentUsd === "number" ? prevHousehold.spentUsd : -1,
  linked: Boolean(prevHousehold.linked),
  autonomy: prevHousehold.autonomy ?? "play",
};
const hh = manifest.household;
const energy = hh.spentUsd < 0 ? 1 : clamp(1 - hh.spentUsd / Math.max(1, hh.budgetUsd));

// ---- Moods --------------------------------------------------------------------------------------
const moodDef = (id) => needs.moods.find((m) => m.id === id);
function mood(all) {
  const values = all.filter((n) => n.id !== "trust"); // trust is a career ladder, not a need
  const v = Object.fromEntries(values.map((n) => [n.id, n.value]));
  const avg = values.reduce((a, n) => a + n.value, 0) / Math.max(1, values.length);
  const lowest = [...values].sort((a, b) => a.value - b.value)[0];
  let id;
  if ((v.energy ?? 1) < 0.15) id = "tense";
  else if (lowest?.id === "social" && lowest.value < 0.3) id = "bored";
  else if (lowest && lowest.value < 0.3) id = "uncomfortable";
  else if (avg >= 0.75) id = "inspired";
  else if (avg >= 0.6) id = "focused";
  else id = "fine";
  const m = moodDef(id);
  const reason = id === "tense" ? "The household budget is nearly spent."
    : id === "bored" || id === "uncomfortable" ? `${lowest.label} is low.`
    : id === "inspired" ? "Every need is well met." : "";
  return { mood: m.label, moodColor: m.plumbob, moodReason: reason };
}

// ---- Agencies -----------------------------------------------------------------------------------
const lastChat = new Map((manifest.agencies ?? []).map((a) => [a.projectId, a.chats?.[0]?.updatedAt]));
for (const f of manifest.tower.floors) {
  const recent = lastChat.get(f.projectId) ?? f.updatedAt;
  const vals = {
    energy,
    focus: 1, // no briefs yet
    knowledge: Math.log1p(f.docs) / Math.log1p(8),
    memory: f.memoryFiles / 3,
    social: f.chats > 0 || f.active ? 1 - days(recent) / 60 : 0,
    trust: 1 / needs.trustRungs.length,
  };
  f.needs = needs.agentNeeds.map((n) => ({ id: n.id, label: n.label, value: r2(vals[n.id]) }));
  f.trustRung = 1;
  f.trustTitle = needs.trustRungs[0];
  Object.assign(f, mood(f.needs));
}

// ---- Coworkers ----------------------------------------------------------------------------------
// Fallback casting (no Claude result yet): venue by title keywords, traits by a stable hash.
function fallbackVenue(title) {
  const t = title.toLowerCase();
  let best = "plaza", score = 0;
  for (const v of venues) {
    const s = v.topics.reduce((a, k) => a + k.toLowerCase().split(/\s+/).filter((w) => w.length > 3 && t.includes(w)).length, 0);
    if (s > score) { best = v.id; score = s; }
  }
  return best;
}
const funBoost = { cheerful: 0.25, goofball: 0.3, gamer: 0.2, outgoing: 0.15, "music-lover": 0.15, "hot-headed": -0.15, perfectionist: -0.1, loner: -0.05 };

const coworkers = manifest.commerce?.coworkers ?? [];
for (const cw of coworkers) {
  const c = cast[cw.id];
  const h = hash(cw.id);
  cw.venueId = c?.venueId ?? fallbackVenue(cw.title);
  cw.traits = c?.traits?.length ? c.traits : [traits[h % traits.length].id, traits[(h >>> 8) % traits.length].id].filter((x, i, a) => a.indexOf(x) === i);
  cw.nickname = c?.nickname || cw.title.split(/\s+/).slice(0, 3).join(" ");
  cw.occupation = c?.occupation || `${venues.find((v) => v.id === cw.venueId)?.kind ?? "Town"} regular`;
  cw.topic = c?.topic || cw.title;
  cw.cast = c ? "claude" : "fallback";
  const d = days(cw.updatedAt);
  cw.daysSince = Math.round(d);
  const vals = {
    social: 1 - d / 90,
    fun: 0.55 + cw.traits.reduce((a, t) => a + (funBoost[t] ?? 0), 0) + ((h >>> 16) % 11 - 5) / 100,
    depth: cw.messages / 40,
    energy,
  };
  cw.needs = needs.coworkerNeeds.map((n) => ({ id: n.id, label: n.label, value: r2(vals[n.id]) }));
  cw.friendship = r2(0.6 * vals.depth + 0.4 * vals.social);
  Object.assign(cw, mood(cw.needs));
}

// ---- Catalog (labels the HUD shows) -------------------------------------------------------------
const regulars = (id) => coworkers.filter((c) => c.venueId === id).length;
manifest.catalog = {
  traits: traits.map((t) => ({ id: t.id, label: t.label, icon: t.icon, roam: t.drive.roam, social: t.drive.social, pace: t.drive.pace, idle: t.drive.idle })),
  venues: venues.map((v) => ({ id: v.id, name: v.name, kind: v.kind, color: v.color, description: v.description, regulars: regulars(v.id) })),
  skills: skills.map((k) => ({ id: k.id, label: k.label, kind: k.kind ?? "skill" })),
  trustRungs: needs.trustRungs,
  // Single-function agents for the Rooms district. Charters (system prompts) stay on the server.
  agentKinds: agentKinds.map(({ id, title, tagline, color, skills: sk, objects, actions }) => ({ id, title, tagline, color, skills: sk, objects, actions })),
};

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

// ---- Report -------------------------------------------------------------------------------------
const pad = (s, n) => String(s).slice(0, n).padEnd(n);
console.log(`Sims layer → ${manifestPath}`);
console.log(`  household: ${hh.name}, budget $${hh.budgetUsd}, spend ${hh.spentUsd < 0 ? "not linked yet" : "$" + hh.spentUsd}, autonomy ${hh.autonomy}`);
const moods = {};
for (const f of manifest.tower.floors) moods[f.mood] = (moods[f.mood] ?? 0) + 1;
console.log(`  agency moods: ${Object.entries(moods).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
const castN = coworkers.filter((c) => c.cast === "claude").length;
console.log(`  coworkers: ${coworkers.length} (${castN} cast by Claude, ${coworkers.length - castN} fallback)\n`);
console.log(`${pad("Venue", 22)}Regulars`);
for (const v of venues) {
  const who = coworkers.filter((c) => c.venueId === v.id).map((c) => c.nickname);
  console.log(`${pad(v.name, 22)}${who.length}  ${who.slice(0, 6).join(", ")}${who.length > 6 ? ", ..." : ""}`);
}
if (castN < coworkers.length) console.log(`\nTip: npm run city:classify casts the rest with Claude.`);
