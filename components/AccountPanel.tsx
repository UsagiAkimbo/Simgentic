"use client";

import { useState } from "react";
import { useDemo } from "@/lib/demo/context";

// The player's own menu, opened from the name button at the top left: switch player and PIN
// (MemberPicker), how to play, and signing out of the site on this device.

export default function AccountPanel({ name, onSwitch, onClose }: { name: string; onSwitch: () => void; onClose: () => void }) {
  const demo = useDemo();
  const [help, setHelp] = useState(demo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setBusy(true); setError(null);
    try {
      const done = await Promise.all([fetch("/api/household", { method: "DELETE" }), fetch("/api/auth", { method: "DELETE" })]);
      if (done.some((r) => !r.ok)) throw new Error();
      window.location.href = "/login";
    } catch {
      setError("Couldn't sign out. Check your connection and try again."); setBusy(false);
    }
  }

  const row = "w-full rounded-lg bg-slate-800 px-4 py-3 text-left font-semibold hover:bg-slate-700 disabled:opacity-40";
  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-label="Your account" className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">{demo ? "Simgentic demo" : name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        <div className="space-y-2">
          {demo && <p className="text-slate-300">The agents here follow a script. No AI is running, nothing is really sent, and reloading the page starts over. In the full version they do real work.</p>}
          {!demo && <button type="button" className={row} onClick={onSwitch}>Switch player or set a PIN</button>}
          <button type="button" className={row} aria-expanded={help} onClick={() => setHelp((h) => !h)}>How to play</button>
          {help && (
            <ul className="list-disc space-y-2 rounded-lg bg-slate-800/50 py-3 pl-8 pr-4 text-slate-300">
              <li>Each agent does one job and has its own room. <b>Tap an agent</b> to talk, give it a work order or check its memory.</li>
              <li>Grey agents aren&apos;t hired yet and never use AI. <b>Tap one, or press Hire,</b> to bring it in.</li>
              <li><b>Build</b> adds rooms. <b>Buy</b> places objects that give an agent a new ability.</li>
              <li>The clock runs agent life. On <b>Play</b> or <b>Fast</b>, hired agents may study and practise between jobs, which costs a little, up to your daily limit. <b>Pause</b> stops that.</li>
              <li>The money at the top is what&apos;s left of this month&apos;s budget. Tap it for the details.</li>
              <li>In a work order, anything that can&apos;t be taken back waits for your approval.</li>
            </ul>
          )}
          {demo
            ? <button type="button" className={row} onClick={() => window.location.reload()}>Start the demo over</button>
            : <button type="button" className={row} disabled={busy} onClick={signOut}>{busy ? "Signing out…" : "Sign out on this device"}</button>}
        </div>
      </div>
    </div>
  );
}
