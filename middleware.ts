import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, sha256Hex } from "@/lib/auth";
import { EDITION } from "@/lib/edition";

// Paths that must NOT be gated.
// /api/phone is Twilio calling in: it checks X-Twilio-Signature itself (app/api/phone).
// /demo is the public demo (lib/demo): scripted, with no way to reach the real /api.
const PUBLIC_PREFIXES = ["/login", "/api/auth", "/api/phone", "/demo", "/demo-art", "/unity"];

// Unity WebGL needs eval (framework boot) and wasm-unsafe-eval (WASM compile).
// We scope the relaxed CSP to routes that host Unity; everything else gets a
// stricter default. Add new prefixes here when Unity moves to other routes.
const UNITY_PREFIXES = ["/unity-test", "/demo"];

// Desktop-only and developer routes. On the website they answer 404: the old single-room agent
// (/classic, /api/agent) calls Claude without the monthly budget check or the usage ledger, and
// Agencies and the city belong to the desktop app.
const NOT_ON_WEB = ["/classic", "/unity-test", "/api/agent", "/api/agency", "/api/city"];

function hiddenOnWeb(pathname: string): boolean {
  return EDITION === "web" && NOT_ON_WEB.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function needsUnityCsp(pathname: string): boolean {
  return UNITY_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function unityCspHeader(): string {
  return [
    "default-src 'self'",
    // Unity requires unsafe-eval; wasm-unsafe-eval is the narrower modern flag,
    // both included for browser-coverage. blob: and data: cover Unity's worker
    // and inline asset patterns.
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: data:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "media-src 'self' blob: data:",
  ].join("; ");
}

function applySecurityHeaders(res: NextResponse, pathname: string): NextResponse {
  if (needsUnityCsp(pathname)) {
    res.headers.set("Content-Security-Policy", unityCspHeader());
  }
  return res;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (hiddenOnWeb(pathname)) return new NextResponse("Not found", { status: 404 });
  if (isPublic(pathname)) {
    return applySecurityHeaders(NextResponse.next(), pathname);
  }

  const password = process.env.APP_PASSWORD;
  const cookie = req.cookies.get(AUTH_COOKIE)?.value;

  let authed = false;
  if (password && cookie) {
    const expected = await sha256Hex(password);
    authed = cookie === expected;
  }

  if (authed) {
    if (pathname === "/" && EDITION === "web") {
      const office = req.nextUrl.clone();
      office.pathname = "/hq";
      return NextResponse.redirect(office);
    }
    return applySecurityHeaders(NextResponse.next(), pathname);
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = req.nextUrl.clone();
  if (pathname === "/" && EDITION === "web") { // strangers start in the demo
    url.pathname = "/demo";
    return NextResponse.redirect(url);
  }
  url.pathname = "/login";
  url.searchParams.set("from", pathname);
  return NextResponse.redirect(url);
}

export const config = {
  // Run on everything except Next internals, static files, and favicon.
  matcher: ["/((?!_next/|favicon.ico|robots.txt|sitemap.xml).*)"],
};
