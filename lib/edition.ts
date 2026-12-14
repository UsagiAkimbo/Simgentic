// Which Simgentic this build is.
//   "web"      the website: single agents in their rooms (the default)
//   "desktop"  everything, including the city, the Agency tower and the construction site. The
//              Agencies are headed for the desktop and phone apps; set
//              NEXT_PUBLIC_SIMGENTIC_EDITION=desktop in .env.local to work on them locally.
// NEXT_PUBLIC_ so the page and the API routes agree (Next inlines it into the browser bundle).
export type Edition = "web" | "desktop";
export const EDITION: Edition = process.env.NEXT_PUBLIC_SIMGENTIC_EDITION === "desktop" ? "desktop" : "web";
export const agenciesEnabled = () => EDITION === "desktop";
