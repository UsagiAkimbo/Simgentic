import { promises as fs } from "node:fs";
import path from "node:path";

// Stage 1: serves the city manifest built by scripts/import-claude-export.mjs.
// The manifest lives in .data/ (gitignored, never deployed), so this route only has data on the
// machine where the export was imported. On a deployment it answers 404 and /hq shows an empty
// tower. Like every route except /login and /api/auth, it sits behind the password gate.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MANIFEST = path.join(process.cwd(), ".data", "city-manifest.json");

export async function GET() {
  try {
    const json = await fs.readFile(MANIFEST, "utf8");
    return new Response(json, {
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return new Response(
      JSON.stringify({
        error: "No city manifest. Run: node scripts/import-claude-export.mjs",
      }),
      { status: 404, headers: { "content-type": "application/json" } }
    );
  }
}
