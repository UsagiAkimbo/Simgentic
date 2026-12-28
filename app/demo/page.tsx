import type { Metadata } from "next";
import DemoOffice from "@/components/DemoOffice";

// The public demo: the real office and panels with scripted agents (lib/demo). No sign-in, no AI,
// nothing leaves the page. middleware.ts lets it through and gives it a CSP that only allows this site.

export const metadata: Metadata = {
  metadataBase: new URL("https://simgentic.vercel.app"),
  title: "Simgentic: an office for your AI agents",
  description: "Walk around a little office where every AI agent has a room and a job. Try the demo, no sign-up.",
};

export default function DemoPage() {
  return <DemoOffice />;
}
