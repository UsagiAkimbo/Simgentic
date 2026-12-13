#!/usr/bin/env node
// import-claude-export.mjs — turn a claude.ai data export into Simgentic's city manifest.
//
//   node scripts/import-claude-export.mjs [exportDir] [outFile]
//   defaults: .data/claude-export  →  .data/city-manifest.json
//
// Reads the export's zips directly (projects, conversations, memories, claude_code_cloud).
// No dependencies: a small ZIP reader below handles stored and deflated entries.
//
// The manifest carries STRUCTURE ONLY: names, titles, dates, counts and links. Conversation
// text, memory contents, project instructions and knowledge docs stay in the export.
// Everything under .data/ is gitignored. Never move the manifest or the export into Assets/,
// public/ or anywhere else that ships.
//
// Mapping (Simgentic build and launch plan, Stage 1):
//   Projects             → tower floors, oldest at floor 1; empty projects are dim floors
//   Account-level memory → the penthouse
//   Chats tied to a project (through the /projects/<id>/ memory paths they used)
//                        → that project's Agency
//   All other chats      → Commerce district coworkers
//   claude_code_cloud    → agent channels (counts only)

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const exportDir = process.argv[2] ?? ".data/claude-export";
const outFile = process.argv[3] ?? ".data/city-manifest.json";

// ---- Minimal ZIP reader -------------------------------------------------------------------
function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file}: not a zip`);
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error(`${file}: zip64 not supported`);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: bad central directory`);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOffset + 26), lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    entries.set(name, () => (method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : (() => { throw new Error(`${name}: method ${method}`); })()));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function zipFor(category) {
  const f = fs.readdirSync(exportDir).find((n) => n.startsWith(`${category}-`) && n.endsWith(".zip"));
  return f ? readZip(path.join(exportDir, f)) : null;
}
const json = (getter) => JSON.parse(getter().toString("utf8"));

// ---- Load -------------------------------------------------------------------------------
const projectsZip = zipFor("projects");
const convZip = zipFor("conversations");
const memZip = zipFor("memories");
const cloudZip = zipFor("claude_code_cloud");
if (!projectsZip || !convZip) {
  console.error(`Need projects-*.zip and conversations-*.zip in ${exportDir}`);
  process.exit(1);
}

const projects = [...projectsZip].filter(([n]) => n.endsWith(".json")).map(([, g]) => json(g));
const conversations = json([...convZip].find(([n]) => n.endsWith("conversations.json"))[1]);

const PROJECT_PATH = /\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//g;
const projectIds = new Set(projects.map((p) => p.uuid));

// Memory files per project, plus account-level.
const memoryByProject = new Map();
let accountMemoryFiles = 0;
if (memZip) {
  for (const [name, g] of memZip) {
    if (!name.endsWith("memory_files.json")) continue;
    const data = json(g);
    const files = Array.isArray(data.memory_files) ? data.memory_files : Object.values(data.memory_files ?? {});
    for (const m of files) {
      const hit = /^\/projects\/([0-9a-f-]{36})\//.exec(m.path ?? "");
      if (hit) memoryByProject.set(hit[1], (memoryByProject.get(hit[1]) ?? 0) + 1);
      else accountMemoryFiles++;
    }
  }
}

// Link chats to projects by the project memory paths they used; the most-used project wins.
const chatsByProject = new Map();
const coworkers = [];
for (const c of conversations) {
  const counts = new Map();
  for (const m of JSON.stringify(c.chat_messages ?? []).matchAll(PROJECT_PATH)) {
    if (projectIds.has(m[1])) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  const chat = {
    id: c.uuid,
    title: c.name?.trim() || "Untitled chat",
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    messages: (c.chat_messages ?? []).length,
  };
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (best) {
    if (!chatsByProject.has(best[0])) chatsByProject.set(best[0], []);
    chatsByProject.get(best[0]).push(chat);
  } else {
    coworkers.push(chat);
  }
}

// ---- Build ------------------------------------------------------------------------------
const floors = [...projects]
  .sort((a, b) => a.created_at.localeCompare(b.created_at))
  .map((p, i) => {
    const docs = (p.docs ?? []).length;
    const memoryFiles = memoryByProject.get(p.uuid) ?? 0;
    const chats = (chatsByProject.get(p.uuid) ?? []).length;
    const hasInstructions = (p.prompt_template ?? "").trim().length > 0;
    return {
      floor: i + 1,
      projectId: p.uuid,
      name: p.name?.trim() || `Untitled project (${p.created_at.slice(0, 10)})`,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
      docs,
      memoryFiles,
      chats,
      hasInstructions,
      active: docs + memoryFiles + chats > 0 || hasInstructions,
    };
  });

const agencies = floors
  .filter((f) => chatsByProject.has(f.projectId))
  .map((f) => ({
    projectId: f.projectId,
    floor: f.floor,
    chats: chatsByProject.get(f.projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  }));

let channels = null;
if (cloudZip) {
  const cc = (n) => {
    const e = [...cloudZip].find(([name]) => name.endsWith(n));
    return e ? json(e[1]).claude_code_cloud ?? [] : [];
  };
  const transcripts = cc("channel_session_transcripts.json");
  channels = {
    channels: cc("channels/channels.json").length,
    agents: cc("agents.json").length,
    routines: cc("routines.json").length,
    routineRuns: cc("routine_runs.json").length,
    messages: cc("channels/messages.json").length,
    sessions: new Set(transcripts.map((t) => t.session_id)).size,
  };
}

coworkers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  tower: { floors, penthouse: { memoryFiles: accountMemoryFiles } },
  agencies,
  commerce: { coworkers },
  channels,
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));

const active = floors.filter((f) => f.active).length;
const linked = agencies.reduce((n, a) => n + a.chats.length, 0);
console.log(`City manifest → ${outFile}`);
console.log(`  floors: ${floors.length} (${active} lit, ${floors.length - active} dim) + penthouse (${accountMemoryFiles} memory files)`);
console.log(`  agencies: ${agencies.length} projects with ${linked} chats`);
console.log(`  commerce coworkers: ${coworkers.length}`);
if (channels) console.log(`  agent channels: ${channels.channels} (${channels.agents} agents, ${channels.sessions} sessions)`);
