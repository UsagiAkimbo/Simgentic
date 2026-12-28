import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// A short fingerprint of the Unity build in public/, used in its URLs (components/UnityCanvas.tsx).
function unityVersion(): string {
  const web = process.env.NEXT_PUBLIC_SIMGENTIC_EDITION !== "desktop";
  const dir = path.join(process.cwd(), "public", "unity", web ? "Web" : "Build");
  const h = createHash("sha256");
  for (const f of ["loader.js", "framework.js.unityweb", "wasm.unityweb", "data.unityweb"]) {
    const p = path.join(dir, `sprite-agent.${f}`);
    if (!existsSync(p)) return "";
    h.update(readFileSync(p));
  }
  return h.digest("hex").slice(0, 12);
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_UNITY_VERSION: unityVersion() },
  // Room templates are read from disk at runtime; ship them with the server functions on Vercel.
  outputFileTracingIncludes: {
    "/api/**": ["./templates/**/*"],
  },
  // No other site may show Simgentic inside a frame (clickjacking), and no MIME guessing.
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    }, {
      source: "/unity/:path*",
      has: [{ type: "query", key: "v" }],
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    }];
  },
  // On the website, middleware.ts sends / to the office (signed in) or the demo (everyone else).
};

export default nextConfig;
