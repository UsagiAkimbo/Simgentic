"use client";

import { useCallback, useEffect, useState } from "react";
import { useDemo } from "@/lib/demo/context";

// One object, several functions (cuts down on clutter): tapping a filing cabinet or an easel in an
// agent's room opens this panel, with one drawer per thing the object holds.
//   Filing cabinet (Health Aide, HR): the agent's reference tools (app/api/skills) + its file box.
//   Easel (Art Director): make an image, the gallery (app/api/art) + its file box.
// The drawers run the same lookups the agent uses, directly, with no Claude cost.

type Drawer = { name: string; label: string; description: string; field: string | null };
type BoxFile = { name: string; savedAt: string; content: string };
type Generation = { id: string; kind: "image" | "video"; prompt: string; status: string; urls: string[]; usd: number; error?: string; createdAt: string };

// What each drawer does, for people (the tool descriptions are written for the agent).
const ABOUT: Record<string, string> = {
  medication_lookup: "Check a medication's proper name and its brand names (National Library of Medicine).",
  drug_label: "Read the FDA label: what it's for, warnings, when to ask a doctor, and the label's directions.",
  drug_recalls: "See recent FDA recalls that mention a medication.",
  occupation_search: "Find a job role in the U.S. Department of Labor's O*NET list. Each result has a code to use in Job role details.",
  occupation_details: "A job role's typical tasks, skills and knowledge, for job descriptions and interview guides.",
};

const HINT: Record<string, string> = {
  medication_lookup: "Medication name, e.g. lisinopril",
  drug_label: "Medication name, e.g. ibuprofen",
  drug_recalls: "Medication name",
  occupation_search: "Job title or keyword, e.g. receptionist",
  occupation_details: "O*NET code from a search, e.g. 43-4171.00",
};

export default function CabinetPanel({ object, agent, title, onClose, onSpend }: {
  object: "filing-cabinet" | "easel";
  agent: string;
  title: string;
  onClose: () => void;
  onSpend: () => void;
}) {
  const demo = useDemo();
  const easel = object === "easel";
  const [drawers, setDrawers] = useState<Drawer[]>([]);
  const [credits, setCredits] = useState("");
  const [open, setOpen] = useState<string>(easel ? "gallery" : "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (easel) return;
    fetch(`/api/skills?agent=${encodeURIComponent(agent)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (j.error) setError(j.error); else { setDrawers(j.drawers); setCredits(j.credits ?? ""); setOpen((o) => o || j.drawers[0]?.name || "files"); } })
      .catch(() => setError("Couldn't open the cabinet."));
  }, [agent, easel]);

  const tabs: { id: string; label: string }[] = easel
    ? [{ id: "gallery", label: "Gallery" }, ...(demo ? [] : [{ id: "make", label: "Make an image" }]), { id: "files", label: "Files" }]
    : [...drawers.map((d) => ({ id: d.name, label: d.label })), { id: "files", label: "Files" }];

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">{title}&apos;s {easel ? "easel" : "filing cabinet"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        <p className="mb-3 text-slate-400">
          {demo ? (easel ? "Sample pictures. Give the Art Director a job and the new one lands here." : "Documents from finished jobs land here.") : easel ? "Everything the Art Director has made, and a place to make an image yourself." : `Each drawer is one of the ${title}'s tools. Use them yourself, or just ask the ${title}.`}
        </p>
        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        <div className="mb-3 flex flex-wrap gap-1" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={open === t.id} onClick={() => setOpen(t.id)}
              className={`rounded-md px-3 py-1.5 ${open === t.id ? "bg-sky-500 font-semibold text-slate-950" : "bg-slate-800 text-slate-200 hover:bg-slate-700"}`}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="min-h-[12rem] flex-1 overflow-y-auto">
          {open === "files" && <Files agent={agent} />}
          {easel && open === "gallery" && <Gallery />}
          {easel && open === "make" && <Make onMade={() => { onSpend(); setOpen("gallery"); }} />}
          {!easel && drawers.filter((d) => d.name === open).map((d) => <DrawerView key={d.name} agent={agent} drawer={d} />)}
        </div>
        {credits && !easel && <p className="mt-3 text-xs text-slate-500">{credits}</p>}
      </div>
    </div>
  );
}

function DrawerView({ agent, drawer }: { agent: string; drawer: Drawer }) {
  const [value, setValue] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!drawer.field || !value.trim()) return;
    setBusy(true); setText("");
    const r = await fetch("/api/skills", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent, tool: drawer.name, input: { [drawer.field]: value.trim() } }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setText(r.ok ? j.text : j.error ?? "That didn't work.");
  }
  return (
    <div>
      <p className="mb-2 text-slate-300">{ABOUT[drawer.name] ?? drawer.description}</p>
      <form onSubmit={run} className="mb-3 flex gap-2">
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={HINT[drawer.name] ?? ""} aria-label={drawer.label}
          className="min-w-0 flex-1 rounded-md bg-slate-800 px-3 py-2 text-slate-100 ring-1 ring-white/10 focus:outline-none focus:ring-sky-400" />
        <button type="submit" disabled={busy || !value.trim()} className="rounded-md bg-sky-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">{busy ? "Looking…" : "Look up"}</button>
      </form>
      {text && <pre className="whitespace-pre-wrap rounded-lg bg-slate-800/60 p-3 font-sans text-slate-200">{text}</pre>}
    </div>
  );
}

function Files({ agent }: { agent: string }) {
  const [files, setFiles] = useState<BoxFile[] | null>(null);
  const [show, setShow] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/files?agent=${encodeURIComponent(agent)}`, { cache: "no-store" }).then((r) => r.json()).then((j) => setFiles(j.files ?? [])).catch(() => setFiles([]));
  }, [agent]);
  if (!files) return <p className="text-slate-400">Opening…</p>;
  if (!files.length) return <p className="text-slate-400">Nothing filed yet. Documents from finished work orders land here.</p>;
  return (
    <ul className="space-y-2">
      {files.map((f) => (
        <li key={f.name} className="rounded-lg bg-slate-800/60 p-3">
          <button type="button" onClick={() => setShow(show === f.name ? null : f.name)} className="flex w-full text-left">
            <span className="flex-1 font-semibold">{f.name}</span>
            <span className="text-xs text-slate-400">{f.savedAt ? new Date(f.savedAt).toLocaleDateString() : ""}</span>
          </button>
          {show === f.name && <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-200">{f.content}</pre>}
        </li>
      ))}
    </ul>
  );
}

function useArt() {
  const [state, setState] = useState<{ configured: boolean; imageUsd: number; gallery: Generation[] } | null>(null);
  const load = useCallback(() => fetch("/api/art", { cache: "no-store" }).then((r) => r.json()).then(setState).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  return { state, load };
}

function Gallery() {
  const { state, load } = useArt();
  const pending = state?.gallery.some((g) => g.status === "queued" || g.status === "in_progress");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [pending, load]);
  if (!state) return <p className="text-slate-400">Opening…</p>;
  if (!state.gallery.length) return <p className="text-slate-400">{state.configured ? "Nothing yet. Ask the Art Director for an image, or make one yourself." : "The easel isn't switched on for this site yet."}</p>;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {state.gallery.map((g) => (
        <figure key={g.id} className="overflow-hidden rounded-lg bg-slate-800/60">
          {g.urls[0] ? (
            g.kind === "video"
              ? <video src={g.urls[0]} controls className="aspect-square w-full object-cover" />
              : <a href={g.urls[0]} target="_blank" rel="noreferrer"><img src={g.urls[0]} alt={g.prompt} className="aspect-square w-full object-cover" /></a>
          ) : (
            <div className="flex aspect-square items-center justify-center p-3 text-center text-xs text-slate-400">
              {g.status === "queued" || g.status === "in_progress" ? "Painting…" : g.error ?? g.status}
            </div>
          )}
          <figcaption className="line-clamp-2 p-2 text-xs text-slate-300">{g.prompt}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function Make({ onMade }: { onMade: () => void }) {
  const { state } = useArt();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function make(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await fetch("/api/art", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "Couldn't start it."); return; }
    setPrompt(""); onMade();
  }
  if (state && !state.configured) return <p className="text-slate-400">The easel isn&apos;t switched on for this site yet.</p>;
  return (
    <form onSubmit={make}>
      <label htmlFor="art-prompt" className="mb-1 block font-semibold">Describe the image</label>
      <textarea id="art-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4}
        placeholder="A cozy bakery storefront at dawn, warm window light, watercolor style, wide shot"
        className="mb-2 w-full rounded-md bg-slate-800 px-3 py-2 text-slate-100 ring-1 ring-white/10 focus:outline-none focus:ring-sky-400" />
      <p className="mb-3 text-xs text-slate-400">Say what it shows, the style, the light and the framing. Each image costs about ${state ? state.imageUsd.toFixed(4) : "0.003"} and counts toward your monthly budget.</p>
      {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
      <button type="submit" disabled={busy || !prompt.trim()} className="rounded-md bg-sky-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">{busy ? "Starting…" : "Make it"}</button>
    </form>
  );
}
