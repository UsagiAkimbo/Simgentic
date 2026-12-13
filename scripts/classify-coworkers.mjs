#!/usr/bin/env node
// classify-coworkers.mjs — have Claude give each Commerce-district coworker a personality.
//
//   node scripts/classify-coworkers.mjs [--force] [--model claude-sonnet-5-5]
//
// Every regular conversation (a chat outside any Project) is a coworker Sim. For each one,
// Claude reads a short dossier (the chat title, its export summary if any, the opening of the
// first two things you asked and the last one, dates and length) and picks, from the templates:
//   venueId     where the Sim hangs out (templates/venues.json)
//   traits      two Sims-style traits (templates/traits.json)
// and writes:
//   nickname    a playful 1-3 word Sim name drawn from the topic (never a real person's name)
//   occupation  a Mii-style job label, e.g. "Shader Tinkerer"
//   topic       3-6 words on what the chat was about
//
// Uses ANTHROPIC_API_KEY from the environment or .env.local. Dossiers go to the Anthropic API on
// your key. Results are cached per chat in .data/coworker-classifications.json and only re-sent
// when the dossier or catalog changes, or with --force. Run scripts/plan-sims.mjs afterwards.
//
// Needs Node 18+ (built-in fetch). Behind an HTTP proxy, run with NODE_USE_ENV_PROXY=1.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { zipFor, json } from "./lib/claude-export.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const MODEL = opt("--model", "claude-sonnet-5-5");
const FORCE = args.includes("--force");
const DATA = ".data";
const CACHE = path.join(DATA, "coworker-classifications.json");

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
const { venues } = T("venues.json");
const { traits } = T("traits.json");
const manifest = JSON.parse(fs.readFileSync(path.join(DATA, "city-manifest.json"), "utf8"));
const coworkers = manifest.commerce?.coworkers ?? [];
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};

// ---- Dossiers -----------------------------------------------------------------------------
const convZip = zipFor(path.join(DATA, "claude-export"), "conversations");
const byId = new Map(json([...convZip].find(([n]) => n.endsWith("conversations.json"))[1]).map((c) => [c.uuid, c]));
const said = (m) => String(m.text ?? (m.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n")).trim();

function dossier(cw) {
  const c = byId.get(cw.id) ?? {};
  const human = (c.chat_messages ?? []).filter((m) => m.sender === "human").map(said).filter(Boolean);
  const parts = [`Chat title: ${cw.title}`, `Messages: ${cw.messages} · started ${cw.createdAt?.slice(0, 10)} · last opened ${cw.updatedAt?.slice(0, 10)}`];
  if (c.summary?.trim()) parts.push(`Summary: ${c.summary.trim().slice(0, 1200)}`);
  human.slice(0, 2).forEach((t, i) => parts.push(`Opening ask ${i + 1} (excerpt): ${t.slice(0, 600)}`));
  if (human.length > 2) parts.push(`Last ask (excerpt): ${human[human.length - 1].slice(0, 400)}`);
  return parts.join("\n");
}

// ---- Prompt ---------------------------------------------------------------------------------
const catalog = {
  venues: venues.map((v) => ({ id: v.id, name: v.name, kind: v.kind, topics: v.topics })),
  traits: traits.map((t) => ({ id: t.id, label: t.label })),
};
const SYSTEM = `You cast Simgentic's Commerce district. Each of the user's regular Claude conversations becomes a coworker Sim, Mii-style, who hangs out at the venue that fits the conversation's topic. Choose ids only from the catalog. Keep everything light and kind; it is shown in a game.

Answer with ONLY a JSON object:
{
  "venueId": "<venues[].id>",
  "traits": ["<traits[].id>", "<traits[].id>"],        // two different traits that fit how the chat went
  "nickname": "<1-3 words, playful, from the topic; never a real person's name>",
  "occupation": "<Mii-style job label, 1-3 words>",
  "topic": "<3-6 words on what it was about>"
}
Do not quote private details (names, numbers, addresses, health or money specifics) in nickname, occupation or topic.

Catalog:
${JSON.stringify(catalog)}`;

async function callClaude(userText) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 400, system: SYSTEM, messages: [{ role: "user", content: userText }] }),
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

// ---- Run --------------------------------------------------------------------------------------
const venueIds = new Set(venues.map((v) => v.id));
const traitIds = new Set(traits.map((t) => t.id));
const short = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
let inTok = 0, outTok = 0, called = 0, cached = 0, failed = 0;

async function work(cw) {
  const text = dossier(cw);
  const hash = crypto.createHash("sha256").update(MODEL + text + SYSTEM).digest("hex").slice(0, 16);
  if (!FORCE && cache[cw.id]?.hash === hash) { cached++; return; }
  try {
    const { result, usage } = await callClaude(text);
    called++; inTok += usage?.input_tokens ?? 0; outTok += usage?.output_tokens ?? 0;
    const tr = [...new Set((result.traits ?? []).filter((t) => traitIds.has(t)))].slice(0, 2);
    cache[cw.id] = {
      title: cw.title, model: MODEL, hash, at: new Date().toISOString(),
      venueId: venueIds.has(result.venueId) ? result.venueId : "plaza",
      traits: tr,
      nickname: short(result.nickname, 28),
      occupation: short(result.occupation, 32),
      topic: short(result.topic, 60),
    };
    const r = cache[cw.id];
    console.log(`  ${short(cw.title, 30).padEnd(30)} ${r.venueId.padEnd(12)} ${r.traits.join("+").padEnd(24)} ${r.nickname} · ${r.occupation}`);
  } catch (e) {
    failed++;
    console.log(`  ${short(cw.title, 30).padEnd(30)} FAILED: ${e.message}`);
  }
}

console.log(`Casting ${coworkers.length} coworkers with ${MODEL}...`);
const queue = [...coworkers];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
fs.writeFileSync(CACHE, JSON.stringify(cache, null, 2));
console.log(`\nDone: ${called} cast, ${cached} unchanged (cached), ${failed} failed. Tokens: ${inTok} in, ${outTok} out.`);
console.log(`Results → ${CACHE}. Next: node scripts/plan-sims.mjs (or npm run city:plan)`);
