import { promises as fs } from "node:fs";
import path from "node:path";
import { listJobs, loadWorkspaces, online } from "@/lib/runner";

// Serves the city manifest built by scripts/import-claude-export.mjs, plus the project folders
// the local runner serves (lib/runner.ts), which appear as job sites "ws:<id>" in the
// construction district, with a crew for each job the runner is working on.
// The manifest lives in .data/ (gitignored, never deployed). Without it, a city with only the
// runner's sites is served if there are any; otherwise 404 and /hq shows an empty tower.
// Like every route except /login and /api/auth, it sits behind the password gate.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MANIFEST = path.join(process.cwd(), ".data", "city-manifest.json");

type Site = Record<string, unknown> & { id: string };
type Manifest = { construction?: { sites?: Site[]; crews?: Record<string, unknown>[]; cranes?: unknown[] } } & Record<string, unknown>;

async function runnerSites(): Promise<{ sites: Site[]; crews: Record<string, unknown>[] }> {
  const ws = Object.values(await loadWorkspaces());
  if (!ws.length) return { sites: [], crews: [] };
  const jobs = await listJobs({}, 300);
  const sites = ws.map((w) => {
    const mine = jobs.filter((j) => j.workspaceId === w.id);
    const changed = mine.reduce((n, j) => n + (j.result?.files?.length ?? 0), 0);
    const last = mine[0]?.updatedAt ?? w.lastSeen;
    return {
      id: `ws:${w.id}`,
      name: w.name,
      topic: `On your PC${w.kind !== "other" ? ` · ${w.kind}` : ""}${w.git ? ` · ${w.branch || "git"}` : " · no git"}${online(w) ? "" : " · runner offline"}`,
      color: "orange",
      createdAt: w.lastSeen,
      firstActivity: mine.at(-1)?.createdAt ?? w.lastSeen,
      lastActivity: last,
      messages: mine.length * 10,
      files: changed,
      memoryFiles: 0,
      foreman: `${w.name} foreman`,
      paused: !online(w),
      archived: false,
    };
  });
  const crews = jobs
    .filter((j) => j.status === "running" || j.status === "queued")
    .map((j) => ({ id: j.id, startedAt: j.createdAt, turns: j.events.length, siteId: `ws:${j.workspaceId}`, fromRoutine: false }));
  return { sites, crews };
}

export async function GET() {
  let manifest: Manifest | null = null;
  try {
    manifest = JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  } catch { /* none */ }
  const extra = await runnerSites().catch(() => ({ sites: [], crews: [] }));
  if (!manifest && !extra.sites.length) {
    return new Response(JSON.stringify({ error: "No city manifest. Run: node scripts/import-claude-export.mjs" }), { status: 404, headers: { "content-type": "application/json" } });
  }
  manifest ??= { version: 1, tower: { floors: [] } };
  const c = (manifest.construction ??= { sites: [], crews: [], cranes: [] });
  c.sites = [...(c.sites ?? []).filter((s) => !String(s.id).startsWith("ws:")), ...extra.sites];
  c.crews = [...(c.crews ?? []), ...extra.crews];
  c.cranes ??= [];
  return new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
