import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Room templates are read from disk at runtime; ship them with the server functions on Vercel.
  outputFileTracingIncludes: {
    "/api/**": ["./templates/**/*"],
  },
  // The website (lib/edition.ts) opens straight into the rooms instead of the old single-room
  // sprite page. The desktop edition keeps / as it was.
  async redirects() {
    return process.env.NEXT_PUBLIC_SIMGENTIC_EDITION === "desktop" ? [] : [{ source: "/", destination: "/hq", permanent: false }];
  },
};

export default nextConfig;
