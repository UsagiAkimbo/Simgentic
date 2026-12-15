"use client";

import { useCallback, useEffect, useState } from "react";

// Buy mode in the Rooms (app/api/objects, lib/deploy.ts): objects you place in an agent's room
// to give that agent a new ability. Placing is free here; some abilities have their own setup
// and running costs (the telephone needs a Twilio number), which the card says up front.

type Deployable = {
  id: string; label: string; description: string;
  deploy: { ability: string; label: string; agents: string[]; about: string; setup: string };
};
type Placed = { object: string; agent: string; placedAt: string };
type Kind = { id: string; title: string };

const ICON: Record<string, string> = { telephone: "☎" };

export default function BuyPanel({ kinds, onClose, onChanged, onOpenObject }: {
  kinds: Kind[];
  onClose: () => void;
  onChanged: () => void;
  onOpenObject: (object: string, agent: string) => void;
}) {
  const [catalog, setCatalog] = useState<Deployable[]>([]);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [hired, setHired] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/objects", { cache: "no-store" });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { setError(j?.error ?? "Couldn't load the catalog."); return; }
    setCatalog(j.catalog); setPlaced(j.placed); setHired(j.hired);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(op: "place" | "remove", object: string, agent: string) {
    setBusy(true); setError(null);
    const r = await fetch("/api/objects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, object, agent }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "That didn't work."); return; }
    setPlaced(j.placed); onChanged();
    if (op === "place") onOpenObject(object, agent); // straight on to its setup
  }

  const title = (id: string) => kinds.find((k) => k.id === id)?.title ?? id;

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">Buy</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        <p className="mb-4 text-slate-300">Place an object in an agent&apos;s room and the agent gains what it does. Only objects that really work are here; more arrive as their abilities are built.</p>
        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        {catalog.map((o) => (
          <section key={o.id} className="mb-3 rounded-xl bg-slate-800/60 p-4">
            <div className="mb-1 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-700 text-xl" aria-hidden>{ICON[o.id] ?? "▣"}</div>
              <div className="flex-1">
                <div className="font-semibold">{o.label}</div>
                <div className="text-xs text-emerald-300">Gives: {o.deploy.label}</div>
              </div>
            </div>
            <p className="mb-2 text-slate-300">{o.deploy.about}</p>
            <p className="mb-3 text-xs text-slate-400">{o.deploy.setup}</p>
            <div className="space-y-2">
              {o.deploy.agents.map((a) => {
                const isPlaced = placed.some((p) => p.object === o.id && p.agent === a);
                const isHired = hired.includes(a);
                return (
                  <div key={a} className="flex flex-wrap items-center gap-2">
                    <span className="flex-1">{title(a)}&apos;s room{!isHired && <span className="text-slate-500"> (hire the {title(a)} first)</span>}</span>
                    {isPlaced ? (
                      <>
                        <span className="text-xs text-emerald-300">Placed</span>
                        <button type="button" disabled={busy} onClick={() => onOpenObject(o.id, a)} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950">Set up</button>
                        <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Remove the ${o.label.toLowerCase()} from the ${title(a)}'s room? Its ${o.deploy.label.toLowerCase()} stops working and its settings are cleared${o.id === "telephone" ? "; her phone number is given back" : ""}.`)) act("remove", o.id, a); }}
                          className="rounded-md px-2 py-1.5 text-slate-400 hover:bg-white/10">Remove</button>
                      </>
                    ) : (
                      <button type="button" disabled={busy || !isHired} onClick={() => act("place", o.id, a)} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">Place it</button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
