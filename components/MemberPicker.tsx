"use client";

import { useState } from "react";

// "Who's playing?": choose a household member (lib/household.ts), Sims-household style.
// Members with a PIN ask for it; anyone can set their own PIN once signed in.

export type PublicMember = { id: string; name: string; role: "owner" | "member"; hasPin: boolean };

const COLORS = ["#E8A33D", "#4FB3E8", "#C86BFA", "#3BD1A0", "#F07167", "#F4D35E"];

export default function MemberPicker({
  members,
  current,
  onChosen,
  onClose,
}: {
  members: PublicMember[];
  current: PublicMember | null;
  onChosen: (m: PublicMember) => void;
  onClose?: () => void;
}) {
  const [pinFor, setPinFor] = useState<PublicMember | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newPin, setNewPin] = useState("");
  const [pinNote, setPinNote] = useState<string | null>(null);

  async function choose(m: PublicMember, withPin?: string) {
    if (m.hasPin && withPin === undefined) {
      setPinFor(m); setPin(""); setError(null);
      return;
    }
    setBusy(true); setError(null);
    const r = await fetch("/api/household", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: m.id, pin: withPin }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "Couldn't switch."); return; }
    setPinFor(null);
    onChosen(j.current as PublicMember);
  }

  async function savePin() {
    const r = await fetch("/api/household", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin: newPin }) });
    const j = await r.json().catch(() => ({}));
    setPinNote(r.ok ? (newPin ? "PIN set." : "PIN removed.") : j.error ?? "Couldn't save the PIN.");
    if (r.ok) setNewPin("");
  }

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl bg-slate-900 p-6 text-slate-100 shadow-2xl ring-1 ring-white/10">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-xl font-bold">Who&apos;s playing?</h2>
          {onClose && current && (
            <button type="button" className="text-slate-400 hover:text-slate-200" onClick={onClose} aria-label="Close">×</button>
          )}
        </div>
        <p className="mb-5 text-sm text-slate-400">Each person has their own rooms, agents and memories.</p>
        {pinFor ? (
          <form
            className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); choose(pinFor, pin); }}
          >
            <p className="text-sm">PIN for <b>{pinFor.name}</b></p>
            <input
              autoFocus inputMode="numeric" type="password" value={pin} onChange={(e) => setPin(e.target.value)}
              className="w-full rounded-lg bg-slate-800 px-3 py-2 text-lg tracking-widest outline-none ring-1 ring-white/10 focus:ring-sky-400"
            />
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className="flex-1 rounded-lg bg-sky-400 py-2 font-semibold text-slate-950">Continue</button>
              <button type="button" onClick={() => setPinFor(null)} className="rounded-lg px-4 py-2 text-slate-300 ring-1 ring-white/10">Back</button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            {members.map((m, i) => (
              <button
                key={m.id} type="button" disabled={busy} onClick={() => choose(m)}
                className={`flex flex-col items-center gap-2 rounded-xl p-3 ring-1 transition hover:bg-slate-800 ${current?.id === m.id ? "ring-sky-400" : "ring-white/10"}`}
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-full text-2xl font-bold text-slate-950" style={{ background: COLORS[i % COLORS.length] }}>
                  {m.name.replace(/^Mr\.?\s*/i, "").charAt(0).toUpperCase()}
                </span>
                <span className="text-sm font-semibold">{m.name}</span>
                {m.hasPin && <span className="text-[10px] text-slate-400">PIN</span>}
              </button>
            ))}
          </div>
        )}
        {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
        {current && !pinFor && (
          <div className="mt-6 border-t border-white/10 pt-4">
            <p className="mb-2 text-xs text-slate-400">Signed in as <b className="text-slate-200">{current.name}</b>. Keep your profile private with a PIN (4–8 digits; leave empty to remove).</p>
            <div className="flex gap-2">
              <input inputMode="numeric" type="password" value={newPin} onChange={(e) => setNewPin(e.target.value)} placeholder="New PIN"
                className="flex-1 rounded-lg bg-slate-800 px-3 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-sky-400" />
              <button type="button" onClick={savePin} className="rounded-lg px-3 py-1.5 text-sm ring-1 ring-white/10 hover:bg-slate-800">Save PIN</button>
            </div>
            {pinNote && <p className="mt-2 text-xs text-slate-300">{pinNote}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
