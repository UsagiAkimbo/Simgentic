import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Room templates are read from disk at runtime; ship them with the server functions on Vercel.
  outputFileTracingIncludes: {
    "/api/**": ["./templates/**/*"],
  },
};

export default nextConfig;
