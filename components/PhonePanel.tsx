"use client";

import { useCallback, useEffect, useState } from "react";

// The Secretary's phone line (app/api/line, lib/phone.ts), opened by tapping the telephone on her
// desk. The normal path needs nothing technical: type your cell, Simgentic rents her a local
// number, then one tap turns on call forwarding. Using your own Twilio number is tucked away under
// "Advanced" for people who already have one.

type Line = { number: string; cell: string; voice: string; ringSeconds: number; managed?: boolean };
type Data = {
  line: Line | null; placed: boolean; tokenSet: boolean; managedAvailable: boolean;
  webhooks: { voice: string; status: string };
  voices: { id: string; label: string }[];
  recent: { calls: number; last: { at: string; from: string; summary: string } | null };
};

const pretty = (n: string) => { const d = n.replace(/\D/g, "").slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : n; };
const ten = (n: string) => n.replace(/\D/g, "").slice(-10);

// Carrier codes: forward calls you don't answer (and busy), and turn it off again.
const CARRIERS = [
  { id: "verizon", label: "Verizon (or Visible, Straight Talk on Verizon…)", on: (n: string) => `*71${n}`, off: "*73" },
  { id: "gsm", label: "AT&T, T-Mobile, Mint, Cricket, most others", on: (n: string) => `**61*${n}#`, off: "##61#" },
] as const;
const telHref = (code: string) => `tel:${code.replace(/#/g, "%23")}`;

export default function PhonePanel({ onClose, onOpenMessages }: { onClose: () => void; onOpenMessages: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [cell, setCell] = useState("");
  const [voice, setVoice] = useState("");
  const [ring, setRing] = useState(18);
  const [carrier, setCarrier] = useState<(typeof CARRIERS)[number]["id"]>("verizon");
  const [ownNumber, setOwnNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/line", { cache: "no-store" });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { setError(j?.error ?? "Couldn't load the phone line."); return; }
    setData(j);
    if (j.line) { setCell(pretty(j.line.cell)); setVoice(j.line.voice); setRing(j.line.ringSeconds); }
    else setVoice((v) => v || j.voices[0]?.id || "");
  }, []);
  useEffect(() => { load(); }, [load]);

  async function post(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null);
    const r = await fetch("/api/line", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(j.error ?? "That didn't work."); return; }
    setNote(done); setTimeout(() => setNote(null), 2500);
    load();
  }
  function copy(text: string) {
    navigator.clipboard?.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(null), 1500); }).catch(() => {});
  }

  const line = data?.line;
  const c = CARRIERS.find((x) => x.id === carrier)!;
  const settings = (
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="block sm:col-span-1"><span className="text-xs text-slate-400">Your cell (family rings here)</span>
        <input value={cell} onChange={(e) => setCell(e.target.value)} placeholder="(602) 555-0123" inputMode="tel" className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
      <label className="block"><span className="text-xs text-slate-400">Her voice</span>
        <select value={voice} onChange={(e) => setVoice(e.target.value)} className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10">
          {data?.voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select></label>
      <label className="block"><span className="text-xs text-slate-400">Ring you for (seconds)</span>
        <input type="number" min={8} max={40} value={ring} onChange={(e) => setRing(Number(e.target.value))} className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
    </div>
  );

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-sm text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start">
          <h2 className="flex-1 text-lg font-semibold">Phone line</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-slate-400 hover:bg-white/10 hover:text-white">×</button>
        </div>
        {error && <div className="mb-3 rounded-md bg-red-500/15 px-3 py-2 text-red-200">{error}</div>}
        {note && <div className="mb-3 rounded-md bg-emerald-500/15 px-3 py-2 text-emerald-200">{note}</div>}
        {!data ? <p className="text-slate-400">Loading…</p> : !data.placed ? (
          <p className="text-slate-300">Place a telephone in the Secretary&apos;s room first (Buy).</p>
        ) : !line ? (
          <>
            <p className="mb-4 text-slate-300">
              Calls you don&apos;t answer go to your Secretary. She finds out who&apos;s calling, puts family and emergencies through to you, takes messages, and turns away telemarketers, robocalls and scammers.
            </p>
            {data.managedAvailable ? (
              <section className="mb-4 space-y-3 rounded-xl bg-slate-800/60 p-4">
                <h3 className="font-semibold">Give her a phone number</h3>
                {settings}
                <button type="button" disabled={busy || ten(cell).length !== 10} onClick={() => post({ op: "provision", cell, voice, ringSeconds: ring }, "She has a number. Now turn on forwarding below.")}
                  className="w-full rounded-lg bg-sky-500 px-3 py-2 font-semibold text-slate-950 disabled:opacity-40">{busy ? "Getting her a number…" : "Get her a local number"}</button>
                <p className="text-xs text-slate-400">Simgentic rents a number near your area code. Removing the telephone gives it back.</p>
              </section>
            ) : (
              <p className="mb-4 rounded-lg bg-amber-500/10 p-3 text-amber-100">Phone numbers aren&apos;t switched on for this site yet.</p>
            )}
          </>
        ) : (
          <>
            <section className="mb-3 rounded-xl bg-slate-800/60 p-4">
              <div className="text-xs uppercase tracking-wide text-slate-400">Her number</div>
              <div className="text-2xl font-semibold">{pretty(line.number)}</div>
              <p className="mt-1 text-slate-300">
                {data.recent.last
                  ? <>{data.recent.calls} call{data.recent.calls === 1 ? "" : "s"} so far; last from {data.recent.last.from}, {new Date(data.recent.last.at).toLocaleString()}. <button type="button" onClick={onOpenMessages} className="font-semibold text-sky-300 hover:underline">Open Messages</button></>
                  : <>To test her, call this number from another phone.</>}
              </p>
            </section>

            <section className="mb-3 space-y-2 rounded-xl bg-slate-800/60 p-4">
              <h3 className="font-semibold">Send your missed calls to her</h3>
              <select value={carrier} onChange={(e) => setCarrier(e.target.value as typeof carrier)} className="w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" aria-label="Your carrier">
                {CARRIERS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
              <div className="flex flex-wrap gap-2">
                <a href={telHref(c.on(ten(line.number)))} className="rounded-lg bg-sky-500 px-3 py-2 font-semibold text-slate-950">Turn on forwarding</a>
                <a href={telHref(c.off)} className="rounded-lg bg-slate-700 px-3 py-2">Turn it off</a>
              </div>
              <p className="text-xs text-slate-400">
                On your cell, tap the button, then press call. On a computer, dial <span className="font-mono">{c.on(ten(line.number))}</span> on your cell instead. Your phone still rings first; she only answers what you don&apos;t pick up. When she puts someone through, your cell shows her number and a voice says who it is: press 1 to take it.
              </p>
            </section>

            <section className="mb-3 space-y-2 rounded-xl bg-slate-800/60 p-4">
              <h3 className="font-semibold">Settings</h3>
              {settings}
              <button type="button" disabled={busy} onClick={() => post({ op: "settings", cell, voice, ringSeconds: ring }, "Saved.")} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950">Save</button>
            </section>
          </>
        )}

        {/* Renting a number is the normal way; this is only for sites that can't, or lines already set up so. */}
        {data && data.placed && !line?.managed && (!data.managedAvailable || line) && (
          <details className="mt-2 rounded-xl bg-slate-800/30 p-3 text-slate-300">
            <summary className="cursor-pointer text-xs text-slate-400">Advanced: use your own Twilio number</summary>
            <div className="mt-2 space-y-2">
              {!data.managedAvailable && !line && settings}
              <p>Already have a Twilio number? Enter it with your cell. Set its Voice <b>A call comes in</b> webhook (HTTP POST) and <b>Call status changes</b> to:</p>
              {[data.webhooks.voice, data.webhooks.status].map((u) => (
                <div key={u} className="flex items-center gap-2 rounded-md bg-slate-950/60 px-2 py-1.5 font-mono text-xs">
                  <span className="flex-1 break-all">{u}</span>
                  <button type="button" onClick={() => copy(u)} className="rounded px-2 py-0.5 font-sans text-sky-300 hover:bg-white/10">{copied === u ? "Copied" : "Copy"}</button>
                </div>
              ))}
              <p className={data.tokenSet ? "text-xs text-emerald-300" : "text-xs text-amber-300"}>
                {data.tokenSet ? "This site can check Twilio's signatures." : "This site needs TWILIO_AUTH_TOKEN (for that account) set before calls will be accepted."}
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="block"><span className="text-xs text-slate-400">Your Twilio number</span>
                  <input value={ownNumber} onChange={(e) => setOwnNumber(e.target.value)} placeholder="(555) 010-9999" inputMode="tel" className="mt-1 w-40 rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
                <button type="button" disabled={busy || ten(ownNumber).length !== 10 || ten(cell).length !== 10}
                  onClick={() => post({ op: "own", number: ownNumber, cell, voice, ringSeconds: ring }, "Saved.")} className="rounded-md bg-slate-700 px-3 py-1.5 disabled:opacity-40">Use this number</button>
              </div>
              <p className="text-xs text-slate-400">Uses the cell, voice and ring time above.</p>
            </div>
          </details>
        )}

        <p className="mt-3 text-xs text-slate-500">Her thinking on calls counts toward your monthly budget under Usage &amp; credits.</p>
      </div>
    </div>
  );
}
