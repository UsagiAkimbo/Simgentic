// Simgentic's data store for everything about members and their agents: rooms, agent memory and
// call logs, work orders, trust records, growth, the household and the growth budget.
//
// One small document store, two backends:
//   - Postgres when DATABASE_URL is set (the deployed site; e.g. Neon from the Vercel
//     Marketplace). One table, created on first use:  docs(key text primary key, value jsonb, updated_at)
//   - Local files otherwise (npm run dev): key "members/owner/rooms" ↔ .data/members/owner/rooms.json,
//     the same paths the app used before, so existing local data keeps working.
//
// Keys are slash paths of plain segments [A-Za-z0-9._-]. Callers sanitize ids before building keys;
// anything else is refused here so a key can never point outside .data/.
// To copy local .data into a database: npm run db:push (scripts/db-push.mjs).

import { promises as fs } from "node:fs";
import path from "node:path";
import postgres from "postgres";

const SEGMENT = /^[A-Za-z0-9._-]{1,120}$/;

function checkKey(key: string): string {
  const parts = key.split("/");
  if (!parts.length || parts.some((p) => !SEGMENT.test(p) || p === "." || p === "..")) throw new Error(`Bad store key: ${key}`);
  return key;
}
function checkPrefix(prefix: string): string {
  if (!prefix.endsWith("/")) throw new Error(`Store prefixes end with "/": ${prefix}`);
  checkKey(prefix.slice(0, -1));
  return prefix;
}

export type Entry<T> = { key: string; value: T };

interface Backend {
  get(key: string): Promise<unknown | null>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  /** Direct children only: list("members/owner/work/tasks/") → each task, not deeper keys. */
  list(prefix: string): Promise<Entry<unknown>[]>;
}

// ---- Local files ------------------------------------------------------------------------------

const ROOT = path.join(process.cwd(), ".data");
const fileOf = (key: string) => path.join(ROOT, ...key.split("/")) + ".json";

const files: Backend = {
  async get(key) {
    try { return JSON.parse(await fs.readFile(fileOf(key), "utf8")); } catch { return null; }
  },
  async put(key, value) {
    const f = fileOf(key);
    await fs.mkdir(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2));
    await fs.rename(tmp, f);
  },
  async del(key) {
    await fs.rm(fileOf(key), { force: true });
  },
  async list(prefix) {
    const dir = path.join(ROOT, ...prefix.slice(0, -1).split("/"));
    let names: string[] = [];
    try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")); } catch { return []; }
    const out: Entry<unknown>[] = [];
    for (const n of names) {
      const key = prefix + n.slice(0, -5);
      if (!SEGMENT.test(n.slice(0, -5))) continue;
      const value = await files.get(key);
      if (value !== null) out.push({ key, value });
    }
    return out;
  },
};

// ---- Postgres ---------------------------------------------------------------------------------

type Sql = ReturnType<typeof postgres>;
let sqlClient: Sql | null = null;
let ready: Promise<void> | null = null;

function pg(): Sql {
  if (!sqlClient) {
    // prepare:false keeps it working behind transaction poolers (Neon's pooled URL, PgBouncer).
    sqlClient = postgres(process.env.DATABASE_URL!, { prepare: false, max: 3, idle_timeout: 20, connect_timeout: 15, onnotice: () => {} });
  }
  return sqlClient;
}
function init(): Promise<void> {
  ready ??= (async () => {
    await pg()`CREATE TABLE IF NOT EXISTS docs (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

const database: Backend = {
  async get(key) {
    await init();
    const rows = await pg()`SELECT value FROM docs WHERE key = ${key}`;
    return rows.length ? rows[0].value : null;
  },
  async put(key, value) {
    await init();
    const json = pg().json(value as Parameters<Sql["json"]>[0]);
    await pg()`INSERT INTO docs (key, value, updated_at) VALUES (${key}, ${json}, now())
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  },
  async del(key) {
    await init();
    await pg()`DELETE FROM docs WHERE key = ${key}`;
  },
  async list(prefix) {
    await init();
    const rows = await pg()`SELECT key, value FROM docs WHERE starts_with(key, ${prefix}) AND position('/' in substr(key, ${prefix.length + 1})) = 0`;
    return rows.map((r) => ({ key: r.key as string, value: r.value }));
  },
};

// ---- Public API -------------------------------------------------------------------------------

export const usingDatabase = () => Boolean(process.env.DATABASE_URL);
const backend = (): Backend => (usingDatabase() ? database : files);

export const store = {
  async get<T>(key: string): Promise<T | null> {
    return (await backend().get(checkKey(key))) as T | null;
  },
  async put(key: string, value: unknown): Promise<void> {
    await backend().put(checkKey(key), value);
  },
  async del(key: string): Promise<void> {
    await backend().del(checkKey(key));
  },
  async list<T>(prefix: string): Promise<Entry<T>[]> {
    return (await backend().list(checkPrefix(prefix))) as Entry<T>[];
  },
  /** Read-modify-write one document (last writer wins; fine for one household's traffic). */
  async update<T>(key: string, fallback: () => T, fn: (v: T) => void | T): Promise<T> {
    const cur = (await store.get<T>(key)) ?? fallback();
    const next = (fn(cur) ?? cur) as T;
    await store.put(key, next);
    return next;
  },
};

/** Same id cleaning the app has always used for path segments. */
export const safeId = (s: string, fallback = "_") => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80).replace(/^\.+/, "_") || fallback;
