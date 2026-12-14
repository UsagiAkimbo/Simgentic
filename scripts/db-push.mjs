// Copy this machine's local data (.data/) into the database at DATABASE_URL, so the deployed
// site starts with your household, rooms, agents and their memory.
//
//   DATABASE_URL=postgres://... npm run db:push              add what the database doesn't have yet
//   DATABASE_URL=postgres://... npm run db:push -- --overwrite   replace what's there with local copies
//
// Copies .data/household.json, .data/growth-budget.json and everything under .data/members/.
// City files (Agency data for the desktop app) stay local. Reads DATABASE_URL from the
// environment or .env.local; never prints it.

import { promises as fs } from "node:fs";
import path from "node:path";
import postgres from "postgres";

const root = path.join(process.cwd(), ".data");
const overwrite = process.argv.includes("--overwrite");
const SEGMENT = /^[A-Za-z0-9._-]{1,120}$/;

async function envFromFile() {
  if (process.env.DATABASE_URL) return;
  try {
    const text = await fs.readFile(path.join(process.cwd(), ".env.local"), "utf8");
    const m = text.match(/^DATABASE_URL=(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch { /* none */ }
}

async function walk(dir, rel = []) {
  let out = [];
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) out = out.concat(await walk(path.join(dir, e.name), [...rel, e.name]));
    else if (e.name.endsWith(".json")) out.push([...rel, e.name.slice(0, -5)]);
  }
  return out;
}

await envFromFile();
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL (your database's connection string) first, in the environment or .env.local.");
  process.exit(1);
}

const keys = [["household"], ["growth-budget"], ...(await walk(path.join(root, "members"), ["members"]))];
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} });
await sql`CREATE TABLE IF NOT EXISTS docs (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;

let added = 0, replaced = 0, skipped = 0, missing = 0;
for (const parts of keys) {
  if (!parts.every((p) => SEGMENT.test(p) && p !== "." && p !== "..")) { skipped++; continue; }
  const key = parts.join("/");
  let value;
  try { value = JSON.parse(await fs.readFile(path.join(root, ...parts) + ".json", "utf8")); } catch { missing++; continue; }
  const rows = overwrite
    ? await sql`INSERT INTO docs (key, value) VALUES (${key}, ${sql.json(value)})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() RETURNING (xmax = 0) AS inserted`
    : await sql`INSERT INTO docs (key, value) VALUES (${key}, ${sql.json(value)}) ON CONFLICT (key) DO NOTHING RETURNING true AS inserted`;
  if (!rows.length) skipped++;
  else if (rows[0].inserted) added++;
  else replaced++;
}
await sql.end();
console.log(`Done: ${added} added, ${replaced} replaced, ${skipped} already there (or not copyable), ${missing} not found locally.`);
