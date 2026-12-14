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
//   claude_code_cloud    → agent channels (counts) and the Construction district: channels are job
//                          sites, sessions work crews, routines tower cranes, files the materials

import fs from "node:fs";
import path from "node:path";
import { zipFor as zipForDir, json, PROJECT_PATH } from "./lib/claude-export.mjs";

const exportDir = process.argv[2] ?? ".data/claude-export";
const outFile = process.argv[3] ?? ".data/city-manifest.json";
const zipFor = (category) => zipForDir(exportDir, category);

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
let construction = null;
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

  // Construction district: channels are job sites, their agents the foremen, sessions the work
  // crews, routines the tower cranes, saved files the material pile. Names, dates and counts
  // only; no message text, transcripts, instructions or prompts.
  const chList = cc("channels/channels.json").filter((c) => !c.deleted_at);
  const messages = cc("channels/messages.json");
  const agentList = cc("agents.json").filter((a) => !a.deleted_at);
  const files = cc("project_files.json");
  const memFiles = cc("channel_memory_files.json");
  const routineList = cc("routines.json");
  const runs = cc("routine_runs.json");
  // Agents the app named after their channel ("Channel: <id>") read as "<channel> foreman".
  const autoNamed = (n) => /^channel\b/i.test(n) || /^[0-9a-f-]{20,}$/i.test(n);
  const agentName = new Map(agentList.map((a) => [a.agent_id, String(a.name ?? "Agent").trim()]));
  const sites = chList.map((c) => {
    const msgs = messages.filter((m) => m.channel_id === c.channel_id);
    const times = msgs.map((m) => m.created_at).filter(Boolean).sort();
    const agents = [...new Set(msgs.map((m) => m.author_agent_id).filter(Boolean))];
    return {
      id: c.channel_id,
      name: String(c.content?.name ?? "Channel").trim() || "Channel",
      topic: String(c.content?.topic ?? "").trim().slice(0, 140),
      color: String(c.content?.color ?? ""),
      createdAt: c.created_at,
      firstActivity: times[0] ?? c.created_at,
      lastActivity: times[times.length - 1] ?? c.updated_at,
      messages: msgs.length,
      files: files.filter((f) => f.project_id === c.channel_id && !f.folder).length,
      memoryFiles: memFiles.filter((m) => m.channel === c.channel_id || m.channel === c.content?.name).length,
      foreman: agents.length ? (() => { const n = agentName.get(agents[0]) ?? ""; return !n || autoNamed(n) ? `${String(c.content?.name ?? "Site").trim()} foreman` : n; })() : "",
      paused: Boolean(c.paused_at),
      archived: Boolean(c.archived_at),
    };
  });
  // Sessions aren't linked to a channel in the export: each crew goes to the channel that was
  // active when the session started (inside its message window, else the nearest one).
  const sessionStart = new Map();
  const sessionTurns = new Map();
  for (const t of transcripts) {
    if (!sessionStart.has(t.session_id) || t.created_at < sessionStart.get(t.session_id)) sessionStart.set(t.session_id, t.created_at);
    sessionTurns.set(t.session_id, (sessionTurns.get(t.session_id) ?? 0) + 1);
  }
  const ms = (iso) => Date.parse(iso ?? "") || 0;
  const crews = [...sessionStart].sort((a, b) => a[1].localeCompare(b[1])).map(([id, start]) => {
    let best = null, bestGap = Infinity;
    for (const site of sites) {
      const a = ms(site.firstActivity), b = ms(site.lastActivity), t = ms(start);
      const gap = t >= a && t <= b ? 0 : Math.min(Math.abs(t - a), Math.abs(t - b));
      if (gap < bestGap) { best = site; bestGap = gap; }
    }
    return { id, startedAt: start, turns: sessionTurns.get(id) ?? 0, siteId: best?.id ?? "", fromRoutine: runs.some((r) => r.session_id === id) };
  });
  const cranes = routineList.filter((r) => !r.ended_at).map((r) => {
    const rr = runs.filter((x) => x.routine_id === r.routine_id).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
    const last = rr[rr.length - 1];
    return {
      id: r.routine_id,
      name: String(r.name ?? "Routine").trim(),
      cron: r.schedule?.cron ?? "",
      runOnceAt: r.schedule?.run_once_at ?? "",
      enabled: Boolean(r.enabled),
      runs: rr.length,
      succeeded: rr.filter((x) => x.status === "succeeded").length,
      lastRunAt: last?.started_at ?? "",
      lastStatus: last?.status ?? "",
      foreman: r.agent_id ? agentName.get(r.agent_id) ?? "" : "",
    };
  });
  construction = { sites, crews, cranes, agents: agentList.map((a) => ({ id: a.agent_id, name: agentName.get(a.agent_id) })) };
}

coworkers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  tower: { floors, penthouse: { memoryFiles: accountMemoryFiles } },
  agencies,
  commerce: { coworkers },
  channels,
  construction,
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
if (construction) console.log(`  construction: ${construction.sites.length} job sites, ${construction.crews.length} crews, ${construction.cranes.length} cranes`);
