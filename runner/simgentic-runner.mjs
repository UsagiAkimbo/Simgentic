#!/usr/bin/env node
// Simgentic runner: gives your agents hands and eyes on this PC.
//
// It runs Claude Code (the Claude Agent SDK) in the project folders listed in
// runner/runner.config.json, for jobs you approved in Simgentic, and reports back. It only ever
// calls out to your Simgentic site (no ports to open), so it works with the site on this PC or
// online.
//
//   explore  read-only: an agent asks about the real code; nothing is changed
//   work     an approved work order: Claude Code edits the project on a new branch
//            (simgentic/...), and the runner commits it there; nothing touches your main branch
//   merge    you approved the result: merge that branch into the branch it started from
//   discard  you rejected it: go back to the starting branch and delete the job's branch
//
// Rules it enforces, whatever a job says:
//   - work happens only in git projects with no uncommitted changes, one branch per job, and
//     never while an earlier job's branch is still waiting for your merge/discard decision
//   - Claude Code can read, search and edit files, and run a few read-only git commands; it
//     can't push, commit, delete branches, reach the network or run other shell commands
//   - each job has a spending cap (from Simgentic) and a turn limit
//
// Setup: see runner/README.md. Run:  npm run runner

import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// ---- Config ----------------------------------------------------------------------------------

function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnvFile(path.join(ROOT, ".env.local"));
loadEnvFile(path.join(HERE, ".env"));

const CONFIG_FILE = path.join(HERE, "runner.config.json");
if (!existsSync(CONFIG_FILE)) {
  console.error(`Missing ${CONFIG_FILE}. Copy runner.config.example.json to runner.config.json and list your project folders.`);
  process.exit(1);
}
const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
const SERVER = String(config.server ?? "http://localhost:3000").replace(/\/$/, "");
const TOKEN = process.env.RUNNER_TOKEN ?? "";
if (TOKEN.length < 16) {
  console.error("RUNNER_TOKEN is missing or shorter than 16 characters. Put the same value in .env.local (and in your site's environment if it runs online).");
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY isn't set; Claude Code will use its own sign-in if it has one.");
const MODEL = config.model ?? "claude-sonnet-5-5";
const MAX_TURNS = { explore: 25, work: 60 };
const POLL_MS = 5000;

const workspaces = (config.workspaces ?? []).map((w) => ({
  id: String(w.id ?? "").toLowerCase(),
  name: String(w.name ?? w.id),
  path: path.resolve(String(w.path ?? "")),
}));
for (const w of workspaces) {
  if (!/^[a-z0-9-]{1,40}$/.test(w.id)) { console.error(`Workspace id "${w.id}" must be lowercase letters, digits and dashes.`); process.exit(1); }
  if (!existsSync(w.path)) { console.error(`Workspace "${w.id}": folder not found: ${w.path}`); process.exit(1); }
}
if (!workspaces.length) { console.error("No workspaces in runner.config.json."); process.exit(1); }

// ---- Talking to Simgentic --------------------------------------------------------------------

async function api(body) {
  const r = await fetch(`${SERVER}/api/runner`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Simgentic answered ${r.status}`);
  return j;
}

let current = null; // { job, abort: AbortController }
let lastEvent = 0;
const queue = [];
async function event(jobId, kind, text) {
  // Keep progress readable: at most one line a second, except status and errors.
  const now = Date.now();
  if (kind === "text" || kind === "tool") {
    if (now - lastEvent < 1000) { queue.push({ jobId, kind, text }); return; }
  }
  lastEvent = now;
  try {
    const r = await api({ op: "event", jobId, kind, text });
    if (r.cancel && current?.job.id === jobId) current.abort.abort();
  } catch (e) { console.warn(`[event] ${e.message}`); }
}
async function flush(jobId) {
  const mine = queue.filter((q) => q.jobId === jobId);
  queue.length = 0;
  for (const q of mine.slice(-10)) { lastEvent = 0; await event(q.jobId, q.kind, q.text); }
}
setInterval(() => {
  const next = queue.shift();
  if (next) { queue.length = Math.min(queue.length, 20); event(next.jobId, next.kind, next.text); }
}, 1100);

// ---- Git -------------------------------------------------------------------------------------

async function gitRaw(cwd, ...args) {
  const { stdout } = await run("git", args, { cwd, maxBuffer: 20 * 1024 * 1024, windowsHide: true });
  return stdout;
}
const git = async (cwd, ...args) => (await gitRaw(cwd, ...args)).trim();

async function describe(w) {
  const kind = existsSync(path.join(w.path, "Assets")) && existsSync(path.join(w.path, "ProjectSettings")) ? "unity"
    : existsSync(path.join(w.path, "package.json")) ? "node" : "other";
  let isGit = false, branch = "", dirty = false;
  try {
    isGit = (await git(w.path, "rev-parse", "--is-inside-work-tree")) === "true";
    if (isGit) {
      branch = await git(w.path, "rev-parse", "--abbrev-ref", "HEAD");
      dirty = (await git(w.path, "status", "--porcelain")).length > 0;
    }
  } catch { /* not a repo, or git missing */ }
  return { id: w.id, name: w.name, path: w.path, kind, git: isGit, branch, dirty };
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "work";

// ---- Claude Code -----------------------------------------------------------------------------

const READ_TOOLS = ["Read", "Glob", "Grep", "LS"];
const GIT_READ = ["Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)"];
const NEVER = ["WebFetch", "WebSearch", "Bash(git push:*)", "Bash(git commit:*)", "Bash(git checkout:*)", "Bash(git branch:*)", "Bash(git reset:*)", "Bash(rm:*)", "Bash(del:*)"];

function describeTool(name, input = {}) {
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? "";
  return `${name}${target ? ` ${String(target).replace(/\\/g, "/").split("/").slice(-3).join("/")}` : ""}`;
}

async function runClaude(job, w, info, kind) {
  const unity = info.kind === "unity"
    ? " This is a Unity project: never edit Library/, Temp/, Logs/, UserSettings/ or .meta files unless the work order is about them, and keep every script compiling."
    : "";
  const append = kind === "explore"
    ? `You are answering a question for a Simgentic agent about the project "${w.name}". Read only: change nothing. Answer concisely with the file paths and names that matter, quote short snippets where they settle the question, and say plainly what you couldn't find.${unity}`
    : `You are carrying out a Simgentic work order in "${w.name}", approved by the owner. Make the changes the work order asks for, nothing more. Don't commit, push or switch branches: the runner does that. When you finish, reply with a short summary: what you changed and where, how the owner can check it, and anything you left undone or are unsure about.${unity}`;
  const options = {
    cwd: w.path,
    model: MODEL,
    maxTurns: MAX_TURNS[kind],
    maxBudgetUsd: job.budgetUsd,
    permissionMode: "dontAsk",
    allowedTools: kind === "explore" ? [...READ_TOOLS, ...GIT_READ] : [...READ_TOOLS, "Edit", "MultiEdit", "Write", ...GIT_READ],
    disallowedTools: kind === "explore" ? ["Edit", "MultiEdit", "Write", "NotebookEdit", ...NEVER] : NEVER,
    systemPrompt: { type: "preset", preset: "claude_code", append },
    settingSources: ["project"], // the project's own CLAUDE.md and settings
    abortController: current.abort,
  };
  let result = null;
  for await (const m of query({ prompt: job.prompt, options })) {
    if (m.type === "assistant") {
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && b.text?.trim()) event(job.id, "text", b.text.trim().slice(0, 400));
        if (b.type === "tool_use") event(job.id, "tool", describeTool(b.name, b.input));
      }
    } else if (m.type === "result") {
      result = m;
    }
  }
  if (!result) throw new Error("Claude Code ended without a result.");
  return result;
}

// ---- Jobs ------------------------------------------------------------------------------------

async function doJob(job) {
  const w = workspaces.find((x) => x.id === job.workspaceId);
  if (!w) throw new Error(`This runner doesn't serve "${job.workspaceId}".`);
  const info = await describe(w);
  const started = Date.now();

  if (job.kind === "explore") {
    await event(job.id, "status", `Reading ${w.name}…`);
    const r = await runClaude(job, w, info, "explore");
    if (r.subtype !== "success") throw Object.assign(new Error(r.errors?.join("; ") || r.subtype), { cost: r.total_cost_usd });
    return { summary: r.result, costUsd: r.total_cost_usd, turns: r.num_turns, durationMs: Date.now() - started };
  }

  if (!info.git) throw new Error(`${w.name} isn't a git repository, so there'd be no safe way to review or undo changes. Put it under git first.`);

  if (job.kind === "merge" || job.kind === "discard") {
    const { branch, base } = JSON.parse(job.prompt);
    if (!branch?.startsWith("simgentic/")) throw new Error("Only Simgentic branches can be merged or discarded here.");
    const target = base || "main";
    if (info.dirty) throw new Error(`${w.name} has uncommitted changes. Commit or stash them first.`);
    await git(w.path, "checkout", target);
    if (job.kind === "merge") {
      await git(w.path, "-c", "user.name=Simgentic runner", "-c", "user.email=runner@simgentic.local", "merge", "--no-ff", "-m", `Merge ${branch} (Simgentic)`, branch);
      await git(w.path, "branch", "-d", branch);
      return { summary: `Merged ${branch} into ${target}.`, branch, baseBranch: target, commit: await git(w.path, "rev-parse", "HEAD"), durationMs: Date.now() - started };
    }
    await git(w.path, "branch", "-D", branch);
    return { summary: `Discarded ${branch}; ${w.name} is back on ${target}.`, branch, baseBranch: target, durationMs: Date.now() - started };
  }

  // work
  if (info.branch.startsWith("simgentic/")) throw new Error(`${w.name} is still on ${info.branch} from an earlier job. Merge or discard that job first.`);
  if (info.dirty) {
    const files = (await gitRaw(w.path, "status", "--porcelain")).split(/\r?\n/).filter(Boolean).slice(0, 5).map((l) => l.slice(3)).join(", ");
    throw new Error(`${w.name} has uncommitted changes (${files}…). Commit or stash them so the agent's work stays separate from yours.`);
  }
  const base = info.branch;
  const branch = `simgentic/${new Date().toISOString().slice(0, 10)}-${slug(job.title)}-${job.id.slice(0, 6)}`;
  await git(w.path, "checkout", "-b", branch);
  await event(job.id, "status", `Working on a new branch: ${branch}`);
  let r;
  try {
    r = await runClaude(job, w, info, "work");
  } catch (e) {
    await finishBranch(w.path, base, branch, job.title, false);
    throw e;
  }
  const changed = await finishBranch(w.path, base, branch, job.title, r.subtype === "success");
  if (r.subtype !== "success") throw Object.assign(new Error(r.errors?.join("; ") || r.subtype), { cost: r.total_cost_usd });
  return {
    summary: r.result + (changed.files.length ? "" : "\n\n(No files were changed.)"),
    branch: changed.files.length ? branch : undefined,
    baseBranch: base,
    commit: changed.commit,
    files: changed.files,
    costUsd: r.total_cost_usd,
    turns: r.num_turns,
    durationMs: Date.now() - started,
  };
}

// Commit what the job changed on its branch, or, if nothing changed or it failed, go back.
async function finishBranch(cwd, base, branch, title, keep) {
  const status = await git(cwd, "status", "--porcelain");
  if (!keep || !status) {
    if (status) { await git(cwd, "stash", "push", "--include-untracked", "-m", `simgentic: unfinished ${branch}`); }
    await git(cwd, "checkout", base);
    await git(cwd, "branch", "-D", branch);
    return { files: [], commit: undefined };
  }
  await git(cwd, "add", "-A");
  await git(cwd, "-c", "user.name=Simgentic runner", "-c", "user.email=runner@simgentic.local", "commit", "-m", `Simgentic: ${title}`, "-m", "Made by Claude Code for a Simgentic work order. Merge or discard it from Simgentic.");
  const numstat = await git(cwd, "diff", "--numstat", `${base}..${branch}`);
  const files = numstat.split(/\r?\n/).filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split("\t");
    return { path: p.join("\t"), added: Number(a) || 0, removed: Number(d) || 0 };
  });
  return { files, commit: await git(cwd, "rev-parse", "HEAD") };
}

// ---- Main loop -------------------------------------------------------------------------------

async function tick() {
  const infos = await Promise.all(workspaces.map(describe));
  const r = await api({ op: "heartbeat", workspaces: infos, running: current ? [current.job.id] : [], idle: !current });
  if (current && r.cancel?.includes(current.job.id)) current.abort.abort();
  if (!current && r.job) {
    const job = r.job;
    current = { job, abort: new AbortController() };
    console.log(`[job] ${job.kind}: ${job.title}`);
    doJob(job)
      .then(async (result) => { await flush(job.id); return api({ op: "finish", jobId: job.id, status: "done", result }); })
      .catch((e) => {
        const cancelled = current?.abort.signal.aborted;
        console.warn(`[job] ${cancelled ? "stopped" : "failed"}: ${e.message}`);
        return api({ op: "finish", jobId: job.id, status: cancelled ? "cancelled" : "failed", result: { error: e.message, costUsd: e.cost ?? 0 } });
      })
      .catch((e) => console.warn(`[finish] ${e.message}`))
      .finally(() => { current = null; });
  }
}

console.log(`Simgentic runner → ${SERVER}`);
for (const w of workspaces) console.log(`  ${w.id}: ${w.path}`);
let failures = 0;
for (;;) {
  try { await tick(); if (failures) console.log("Connected again."); failures = 0; }
  catch (e) { if (failures++ % 12 === 0) console.warn(`Can't reach Simgentic (${e.message}). Retrying…`); }
  await new Promise((res) => setTimeout(res, POLL_MS));
}
