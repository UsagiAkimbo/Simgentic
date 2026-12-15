"use client";

import { useCallback, useEffect, useState } from "react";

// The Secretary's phone line (app/api/line, lib/phone.ts): opened by tapping the telephone on her
// desk. Setup is four steps; each one shows whether it's done.

type Line = { number: string; cell: string; voice: string; ringSeconds: number };
type Data = {
  line: Line | null; placed: boolean; tokenSet: boolean;
  webhooks: { voice: string; status: string };
  voices: { id: string; label: string }[];
  recent: { calls: number; last: { at: string; from: string; summary: string } | null };
};

const pretty = (n: string) => { const d = n.replace(/\D/g, "").slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : n; };
const tenDigits = (n: string) => n.replace(/\D/g, "").slice(-10);

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: React.ReactNode }) {
  return (
    <section className="mb-3 rounded-xl bg-slate-800/60 p-4">
      <div className="mb-2 flex items-center gap-2">
        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${done ? "bg-emerald-400 text-slate-950" : "bg-slate-600 text-slate-200"}`}>{done ? "✓" : n}</span>
        <h3 className="font-semibold">{title}</h3>
      </div>
      <div className="space-y-2 text-slate-300">{children}</div>
    </section>
  );
}

export default function PhonePanel({ onClose, onOpenMessages }: { onClose: () => void; onOpenMessages: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [number, setNumber] = useState("");
  const [cell, setCell] = useState("");
  const [voice, setVoice] = useState("");
  const [ring, setRing] = useState(18);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/line", { cache: "no-store" });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { setError(j?.error ?? "Couldn't load the phone line."); return; }
    setData(j);
    if (j.line) { setNumber(pretty(j.line.number)); setCell(pretty(j.line.cell)); setVoice(j.line.voice); setRing(j.line.ringSeconds); }
    else setVoice(j.voices[0]?.id ?? "");
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    setError(null);
    const r = await fetch("/api/line", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ number, cell, voice, ringSeconds: ring }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't save."); return; }
    setSaved(true); setTimeout(() => setSaved(false), 1500);
    load();
  }
  function copy(text: string) {
    navigator.clipboard?.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(null), 1500); }).catch(() => {});
  }

  const line = data?.line;
  const fwd = line ? tenDigits(line.number) : "TWILIO-NUMBER";
  const Copy = ({ text }: { text: string }) => (
    <div className="flex items-center gap-2 rounded-md bg-slate-950/60 px-2 py-1.5 font-mono text-xs">
      <span className="flex-1 break-all">{text}</span>
      <button type="button" onClick={() => copy(text)} className="rounded px-2 py-0.5 font-sans text-sky-300 hover:bg-white/10">{copied === text ? "Copied" : "Copy"}</button>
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
        {!data ? <p className="text-slate-400">Loading…</p> : !data.placed ? (
          <p className="text-slate-300">Place a telephone in the Secretary&apos;s room first (Buy mode).</p>
        ) : (
          <>
            <p className="mb-4 text-slate-300">
              Calls you don&apos;t answer go to your Secretary. She greets the caller, finds out who it is, puts family and emergencies through to you, takes messages, and turns away telemarketers, robocalls and scammers. You see every call under her Messages.
            </p>
            {data.recent.last && (
              <div className="mb-4 rounded-lg bg-emerald-500/10 p-3 text-emerald-100">
                Working: {data.recent.calls} call{data.recent.calls === 1 ? "" : "s"} so far. Last from {data.recent.last.from}, {new Date(data.recent.last.at).toLocaleString()}.
                <button type="button" onClick={onOpenMessages} className="ml-2 font-semibold text-sky-300 hover:underline">Open Messages</button>
              </div>
            )}

            <Step n={1} done={Boolean(line)} title="Get a Twilio number">
              <p>Sign up at twilio.com, buy a local phone number with voice, and enter it below with your own cell (where family calls ring).</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block"><span className="text-xs text-slate-400">Twilio number</span>
                  <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="(555) 010-9999" inputMode="tel" className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
                <label className="block"><span className="text-xs text-slate-400">Your cell</span>
                  <input value={cell} onChange={(e) => setCell(e.target.value)} placeholder="(555) 010-2222" inputMode="tel" className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
                <label className="block"><span className="text-xs text-slate-400">Her voice</span>
                  <select value={voice} onChange={(e) => setVoice(e.target.value)} className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10">
                    {data.voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select></label>
                <label className="block"><span className="text-xs text-slate-400">Ring your cell for (seconds)</span>
                  <input type="number" min={8} max={40} value={ring} onChange={(e) => setRing(Number(e.target.value))} className="mt-1 w-full rounded-md bg-slate-950/60 px-2 py-1.5 ring-1 ring-white/10" /></label>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={save} className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950">{saved ? "Saved" : "Save"}</button>
                <span className="text-xs text-slate-400">US numbers only for now.</span>
              </div>
            </Step>

            <Step n={2} done={data.tokenSet} title="Let Simgentic recognise Twilio">
              <p>In Vercel, add the environment variable <b>TWILIO_AUTH_TOKEN</b> with your Twilio Auth Token (Twilio Console, Account Info), then redeploy. Simgentic uses it to refuse any call that doesn&apos;t really come from Twilio.</p>
              <p className={data.tokenSet ? "text-emerald-300" : "text-amber-300"}>{data.tokenSet ? "The token is set." : "Not set yet."}</p>
            </Step>

            <Step n={3} done={data.recent.calls > 0} title="Point the Twilio number at Simgentic">
              <p>In the Twilio Console, open your number&apos;s configuration. Under Voice, set <b>A call comes in</b> to Webhook, HTTP POST:</p>
              <Copy text={data.webhooks.voice} />
              <p>and <b>Call status changes</b> to:</p>
              <Copy text={data.webhooks.status} />
              <p>Save, then call the Twilio number from any phone. The Secretary should answer; the call appears under her Messages.</p>
            </Step>

            <Step n={4} done={false} title="Forward your cell to the Secretary">
              <p>Dial one of these on your cell, then press call. Ask your carrier if a code doesn&apos;t take.</p>
              <ul className="space-y-1">
                <li><b>Verizon</b> (and carriers on its network), busy or unanswered: <span className="font-mono">*71{fwd}</span> · turn off: <span className="font-mono">*73</span></li>
                <li><b>AT&amp;T, T-Mobile</b> and most others, unanswered: <span className="font-mono">**61*{fwd}#</span> · when busy: <span className="font-mono">**67*{fwd}#</span> · turn off: <span className="font-mono">##61#</span>, <span className="font-mono">##67#</span></li>
              </ul>
              <p className="text-xs text-slate-400">
                Forward unanswered calls rather than all calls, so you still get first pick. When she puts someone through, your cell shows the Twilio number and a voice says who&apos;s calling; press 1 to take it. If you don&apos;t, she goes back to the caller and takes a message.
              </p>
            </Step>

            <p className="text-xs text-slate-500">
              Costs: the Secretary&apos;s thinking counts toward your monthly budget under Usage &amp; credits. Twilio bills the number and call minutes separately on your Twilio account.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
