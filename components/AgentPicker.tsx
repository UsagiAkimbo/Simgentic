"use client";

// Choose an agent type: hiring one gives it a furnished default room in the Rooms district
// (app/api/rooms). Shown to a household member who has no agents yet, and from the map's
// "+ Hire an agent".

export type KindCard = {
  id: string;
  title: string;
  tagline: string;
  color: string;
  skills: string[];
  hired: boolean;
  hasRoom: boolean;
};

export default function AgentPicker({ kinds, first, busy, message, onHire, onVisit, onClose }: {
  kinds: KindCard[];
  first: boolean;
  busy: boolean;
  message: string | null;
  onHire: (kind: string) => void;
  onVisit: () => void;
  onClose: () => void;
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-3xl overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start gap-3">
          <h2 className="flex-1 text-xl font-semibold">{first ? "Choose your first agent" : "Hire an agent"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        <p className="mb-4 text-sm text-slate-300">
          Each agent does one job well and lives in its own furnished room. Tap them there to talk, give work orders and watch them work. You can build more rooms, or grow into an Agency later.
        </p>
        {message && <div className="mb-3 rounded-md bg-amber-500/15 px-3 py-2 text-sm text-amber-100">{message}</div>}
        <div className="grid gap-3 sm:grid-cols-3">
          {kinds.map((k) => (
            <div key={k.id} className="flex flex-col rounded-xl bg-slate-800/70 p-4 ring-1 ring-white/5">
              <div className="mb-2 flex items-center gap-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-full text-lg font-bold text-slate-950" style={{ background: k.color }}>{k.title[0]}</span>
                <span className="font-semibold">{k.title}</span>
              </div>
              <p className="mb-2 text-sm text-slate-300">{k.tagline}</p>
              <ul className="mb-3 flex flex-wrap gap-1 text-xs">
                {k.skills.slice(0, 5).map((s) => <li key={s} className="rounded-full bg-slate-700/70 px-2 py-0.5 text-slate-200">{s}</li>)}
              </ul>
              <div className="mt-auto">
                {k.hired ? (
                  <button type="button" disabled={busy} onClick={onVisit} className="w-full rounded-md bg-slate-700 px-3 py-2 text-sm font-semibold">Hired · visit their room</button>
                ) : (
                  <button type="button" disabled={busy || !k.hasRoom} onClick={() => onHire(k.id)} className="w-full rounded-md bg-sky-500 px-3 py-2 text-sm font-semibold text-slate-950 disabled:opacity-40">
                    {k.hasRoom ? `Hire the ${k.title}` : "Room coming soon"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
