#!/usr/bin/env node
// classify-agencies.mjs — have Claude staff each project's Agency from the templates.
//
//   node scripts/classify-agencies.mjs [--force] [--only "Project name"] [--model claude-sonnet-5-5]
//
// For every project with content, sends Claude a short dossier (name, description, instructions,
// knowledge doc names and short excerpts, memory excerpts, linked chat titles) plus the template
// catalog, and asks for: the industry firm, the two best specialists, the function profile, a
// one-line rationale, and any role the templates are missing.
//
// Uses ANTHROPIC_API_KEY from the environment or .env.local. Your project content goes to the
// Anthropic API on your key (approved by Mr. Pena, 2026-12-13). Results are cached per project in
// .data/agency-classifications.json and only re-sent when the dossier changes or with --force.
// Pins in .data/agency-overrides.json are passed as fixed: Claude then only staffs the roster.
// Missing-role suggestions collect in .data/suggested-roles.json for review; nothing is added to
// templates/ automatically. Run plan-agencies.mjs afterwards to apply the results.
//
// Needs Node 18+ (built-in fetch). Behind an HTTP proxy, run with NODE_USE_ENV_PROXY=1.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { zipFor, json } from "./lib/claude-export.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const MODEL = opt("--model", "claude-sonnet-5-5");
const ONLY = opt("--only", null);
const FORCE = flag("--force");
const DATA = ".data";
const EXPORT = path.join(DATA, "claude-export");
const CACHE = path.join(DATA, "agency-classifications.json");
const SUGGEST = path.join(DATA, "suggested-roles.json");

function apiKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  if (fs.existsSync(".env.local")) {
    const m = /^ANTHROPIC_API_KEY=(.+)$/m.exec(fs.readFileSync(".env.local", "utf8"));
    if (m) return m[1].trim().replace(/^["']|["']$/g, "");
  }
  throw new Error("ANTHROPIC_API_KEY not set (environment or .env.local).");
}
const KEY = apiKey();

const T = (f) => JSON.parse(fs.readFileSync(path.join("templates", f), "utf8"));
const { functions } = T("functions.json");
const { roles } = T("roles.json");
const { industries } = T("industries.json");
const manifest = JSON.parse(fs.readFileSync(path.join(DATA, "city-manifest.json"), "utf8"));
const overrides = fs.existsSync(path.join(DATA, "agency-overrides.json"))
  ? JSON.parse(fs.readFileSync(path.join(DATA, "agency-overrides.json"), "utf8")) : {};
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};

// ---- Dossiers ---------------------------------------------------------------------------------
const projects = new Map();
for (const [n, g] of zipFor(EXPORT, "projects")) if (n.endsWith(".json")) { const p = json(g); projects.set(p.uuid, p); }
const memory = new Map();
const memZip = zipFor(EXPORT, "memories");
if (memZip) for (const [n, g] of memZip) {
  if (!n.endsWith("memory_files.json")) continue;
  const d = json(g);
  for (const m of Array.isArray(d.memory_files) ? d.memory_files : Object.values(d.memory_files ?? {})) {
    const hit = /^\/projects\/([0-9a-f-]{36})\//.exec(m.path ?? "");
    if (hit) memory.set(hit[1], ((memory.get(hit[1]) ?? "") + "\n" + String(m.content ?? "")).slice(0, 3000));
  }
}
const chats = new Map((manifest.agencies ?? []).map((a) => [a.projectId, a.chats.map((c) => c.title)]));

function dossier(floor) {
  const p = projects.get(floor.projectId) ?? {};
  const docs = p.docs ?? [];
  const parts = [`Project name: ${floor.name}`];
  if (p.description?.trim()) parts.push(`Description: ${p.description.trim().slice(0, 1500)}`);
  if (p.prompt_template?.trim()) parts.push(`Project instructions (excerpt): ${p.prompt_template.trim().slice(0, 3000)}`);
  if (docs.length) {
    parts.push(`Knowledge docs (${docs.length}): ${docs.map((d) => d.filename).join(", ").slice(0, 1500)}`);
    for (const d of docs.slice(0, 6)) parts.push(`--- Excerpt of ${d.filename} ---\n${String(d.content ?? "").slice(0, 1200)}`);
  }
  const mem = memory.get(floor.projectId);
  if (mem?.trim()) parts.push(`--- Project memory (excerpt) ---\n${mem.trim()}`);
  const ct = chats.get(floor.projectId);
  if (ct?.length) parts.push(`Chat titles: ${ct.slice(0, 20).join("; ")}`);
  return parts.join("\n\n");
}
const hasContent = (floor) => floor.docs + floor.memoryFiles + floor.chats > 0 || floor.hasInstructions
  || Boolean(projects.get(floor.projectId)?.description?.trim());

// ---- Prompt -------------------------------------------------------------------------------------
const catalog = {
  functions: functions.map((f) => ({ id: f.id, label: f.label })),
  industries: industries.map((i) => ({ id: i.id, firmType: i.firmType, irsCode: i.irs.code, specialists: i.roster.specialists })),
  specialistRoles: roles.filter((r) => r.slot === "specialist").map((r) => ({ id: r.id, title: r.title, functions: Object.keys(r.functions) })),
};
const SYSTEM = `You staff Simgentic Agencies. Each of the user's Claude projects becomes an industry-specific consulting/staffing firm whose AI agents do the project's work. Choose from the template catalog; never invent ids. Base every choice on the project dossier, and say plainly when evidence is thin.

Answer with ONLY a JSON object, no prose around it:
{
  "industryId": "<industries[].id>",
  "confidence": <0..1>,
  "functions": [{"id": "<functions[].id>", "weight": <1..5>}],   // up to 5, strongest first
  "specialists": ["<specialistRoles[].id>", "<specialistRoles[].id>"],  // the two desk specialists, best first; prefer the industry's own list
  "rationale": "<one sentence on why, without quoting private content>",
  "missingRoles": [{"title": "<job title>", "functions": ["<functions[].id>"], "why": "<short>"}]  // roles the catalog lacks for this project; [] if none
}

Template catalog:
${JSON.stringify(catalog)}`;

async function callClaude(userText) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: SYSTEM, messages: [{ role: "user", content: userText }] }),
    });
    if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt)); continue; }
    const body = await res.json();
    if (!res.ok) throw new Error(`API ${res.status}: ${body?.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
    const text = (body.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("No JSON in reply");
    return { result: JSON.parse(m[0]), usage: body.usage };
  }
  throw new Error("Gave up after retries");
}

// ---- Run ----------------------------------------------------------------------------------------
const industryIds = new Set(industries.map((i) => i.id));
const specialistIds = new Set(catalog.specialistRoles.map((r) => r.id));
const functionIds = new Set(functions.map((f) => f.id));
const todo = manifest.tower.floors.filter((f) => (!ONLY || f.name === ONLY) && hasContent(f));
let inTok = 0, outTok = 0, called = 0, cached = 0, failed = 0;
const suggestions = fs.existsSync(SUGGEST) ? JSON.parse(fs.readFileSync(SUGGEST, "utf8")) : {};

async function work(floor) {
  const pin = overrides[floor.projectId] ?? overrides[floor.name];
  const text = dossier(floor) + (pin ? `\n\nThe firm type is fixed by the owner: industryId "${pin}". Keep it and staff the roster.` : "");
  const hash = crypto.createHash("sha256").update(MODEL + text + SYSTEM).digest("hex").slice(0, 16);
  if (!FORCE && cache[floor.projectId]?.hash === hash) { cached++; return; }
  try {
    const { result, usage } = await callClaude(text);
    called++; inTok += usage?.input_tokens ?? 0; outTok += usage?.output_tokens ?? 0;
    // Validate against the catalog; drop anything invented.
    const clean = {
      industryId: industryIds.has(result.industryId) ? result.industryId : null,
      confidence: Math.max(0, Math.min(1, Number(result.confidence) || 0)),
      functions: (result.functions ?? []).filter((f) => functionIds.has(f.id)).slice(0, 5),
      specialists: (result.specialists ?? []).filter((id) => specialistIds.has(id)).slice(0, 2),
      rationale: String(result.rationale ?? "").slice(0, 300),
    };
    cache[floor.projectId] = { project: floor.name, model: MODEL, hash, at: new Date().toISOString(), ...clean };
    if (Array.isArray(result.missingRoles) && result.missingRoles.length) suggestions[floor.name] = result.missingRoles;
    console.log(`  ${floor.name.padEnd(28).slice(0, 28)} ${String(clean.industryId).padEnd(22)} ${clean.confidence.toFixed(2)}  ${clean.specialists.join(", ")}`);
  } catch (e) {
    failed++;
    console.log(`  ${floor.name.padEnd(28).slice(0, 28)} FAILED: ${e.message}`);
  }
}

console.log(`Classifying ${todo.length} projects with ${MODEL}...`);
const queue = [...todo];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
fs.writeFileSync(CACHE, JSON.stringify(cache, null, 2));
fs.writeFileSync(SUGGEST, JSON.stringify(suggestions, null, 2));
console.log(`\nDone: ${called} classified, ${cached} unchanged (cached), ${failed} failed. Tokens: ${inTok} in, ${outTok} out.`);
console.log(`Results → ${CACHE}; role suggestions → ${SUGGEST}. Next: node scripts/plan-agencies.mjs`);
