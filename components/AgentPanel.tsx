"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDemo } from "@/lib/demo/context";
import { CALLS, DemoAgent, TALK } from "@/lib/demo/content";

// The host side of a single-function agent (templates/agents.json), opened from the Sims HUD's pie
// menu (agent.call / agent.talk / agent.messages / agent.contacts). Talks to /api/agents/<kind>.
// The Secretary gets four tabs: Practice call, Messages, Contacts, Talk. Others get Talk.
// Practice calls can be spoken: the browser reads the Secretary's lines aloud and, where the
// browser supports it, the mic button types what you say.

export type AgentMode = "call" | "talk" | "messages" | "contacts";

type Turn = { role: "user" | "assistant"; content: string; sources?: { url: string; title: string }[] };
type Contact = { name: string; phone?: string; relation?: string };
type CallTurn = { from: "caller" | "secretary"; text: string };
type CallLog = { id: string; startedAt: string; endedAt?: string; callerId?: string; callerName?: string; callbackNumber?: string; category?: string; action?: string; summary?: string; transcript: CallTurn[] };
type AgentInfo = { id: string; title: string; tagline: string; color: string; actions: string[] };

const OUTCOME: Record<string, { label: string; tone: string }> = {
  "put-through": { label: "Put through: your phone would ring", tone: "bg-emerald-500/20 text-emerald-200" },
  "take-message": { label: "Message taken", tone: "bg-sky-500/20 text-sky-200" },
  "do-not-call": { label: "Told them: put you on their Do Not Call list", tone: "bg-amber-500/20 text-amber-200" },
  end: { label: "Call ended", tone: "bg-slate-500/20 text-slate-200" },
};
const CATEGORY_TONE: Record<string, string> = {
  contact: "bg-emerald-500/20 text-emerald-200", emergency: "bg-red-500/30 text-red-100", personal: "bg-sky-500/20 text-sky-200",
  business: "bg-indigo-500/20 text-indigo-200", telemarketer: "bg-amber-500/20 text-amber-200", robocall: "bg-slate-500/30 text-slate-200",
  scam: "bg-red-500/20 text-red-200", unknown: "bg-slate-500/20 text-slate-300",
};

type Recognition = { start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; lang: string; interimResults: boolean };

export default function AgentPanel({ kind, mode: initialMode, onClose }: { kind: string; mode: AgentMode; onClose: () => void }) {
  const demo = useDemo();
  const [mode, setMode] = useState<AgentMode>(initialMode);
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [owner, setOwner] = useState("");
  const [history, setHistory] = useState<Turn[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [calls, setCalls] = useState<CallLog[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  // practice call
  const [callId, setCallId] = useState<string | null>(null);
  const [callerId, setCallerId] = useState("");
  const [callTurns, setCallTurns] = useState<CallTurn[]>([]);
  const [outcome, setOutcome] = useState<{ action: string; category: string; summary: string } | null>(null);
  const [speak, setSpeak] = useState(true);
  const [listening, setListening] = useState(false);
  const recognition = useRef<Recognition | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/agents/${kind}`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setError(j.error ?? "Couldn't reach the agent."); return; }
    setAgent(j.agent); setOwner(j.owner); setHistory(j.history ?? []); setContacts(j.contacts ?? []); setCalls(j.calls ?? []);
  }, [kind]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setMode(initialMode); }, [initialMode]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [history, callTurns]);
  useEffect(() => () => { window.speechSynthesis?.cancel(); recognition.current?.stop(); }, []);

  const say = (t: string) => {
    if (!speak || typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(t);
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  };

  async function post(body: object) {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/agents/${kind}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error ?? "Something went wrong."); return null; }
      return j;
    } finally {
      setBusy(false);
    }
  }

  async function sendTalk(line?: string) {
    const text = (line ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setHistory((h) => [...h, { role: "user", content: text }]);
    const j = await post({ op: "talk", text });
    if (j) setHistory((h) => [...h, { role: "assistant", content: j.reply, sources: j.sources }]);
    else setHistory((h) => h.slice(0, -1));
  }

  async function clearTalk() {
    if (!window.confirm(`Clear your conversation with the ${agent?.title ?? "agent"}? They'll forget what was said. This can't be undone.`)) return;
    if (await post({ op: "forget" })) setHistory([]);
  }

  async function startCall() {
    setCallTurns([]); setOutcome(null); setCallId(null);
    const j = await post({ op: "call", callerId: callerId || undefined });
    if (!j) return;
    setCallId(j.callId);
    setCallTurns([{ from: "secretary", text: j.reply }]);
    say(j.reply);
  }

  async function sendCaller(line?: string) {
    const text = (line ?? input).trim();
    if (!text || busy || !callId || outcome) return;
    setInput("");
    setCallTurns((t) => [...t, { from: "caller", text }]);
    const j = await post({ op: "call", callId, text });
    if (!j) { setCallTurns((t) => t.slice(0, -1)); return; }
    setCallTurns((t) => [...t, { from: "secretary", text: j.reply }]);
    say(j.reply);
    if (j.ended) { setOutcome({ action: j.action, category: j.category, summary: j.summary }); load(); }
  }

  function toggleMic() {
    const W = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) { setError("This browser can't listen; type instead."); return; }
    if (listening) { recognition.current?.stop(); return; }
    const rec = new Ctor();
    rec.lang = "en-US"; rec.interimResults = false;
    rec.onresult = (e) => setInput((prev) => `${prev} ${e.results[0][0].transcript}`.trim());
    rec.onend = () => setListening(false);
    recognition.current = rec; setListening(true); rec.start();
  }

  async function saveContacts() {
    const j = await post({ op: "contacts", contacts: contacts.filter((c) => c.name.trim()) });
    if (j) { setContacts(j.contacts); setError(null); }
  }

  // Demo: what you could say next, as buttons. On a call that's a caller to play, then their next line.
  const lastCaller = callTurns.filter((t) => t.from === "caller").map((t) => t.text);
  const script = lastCaller.length ? CALLS.find((c) => c.turns[0].caller === lastCaller[0]) : undefined;
  const suggestions: { label: string; line: string }[] = !demo ? []
    : mode === "talk" ? (TALK[kind as DemoAgent] ?? []).map((t) => ({ label: t.q, line: t.q }))
    : mode !== "call" || !callId || outcome ? []
    : !lastCaller.length ? CALLS.map((c) => ({ label: c.label, line: c.turns[0].caller }))
    : script?.turns[lastCaller.length] ? [{ label: script.turns[lastCaller.length].caller, line: script.turns[lastCaller.length].caller }] : [];

  const isSecretary = kind === "secretary";
  const tabs: { id: AgentMode; label: string }[] = isSecretary
    ? [{ id: "call", label: "Practice call" }, { id: "messages", label: "Messages" }, { id: "contacts", label: "Contacts" }, { id: "talk", label: "Talk" }]
    : [{ id: "talk", label: "Talk" }];

  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-slate-950/40 p-2 sm:items-center sm:p-4" onClick={onClose}>
      <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-slate-900 text-slate-100 shadow-2xl ring-1 ring-white/10" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <span className="h-9 w-9 shrink-0 rounded-full" style={{ background: agent?.color ?? "#888" }} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-bold">{agent?.title ?? "Agent"}{owner ? <span className="font-normal text-slate-400"> · {owner}</span> : null}</h2>
            <p className="truncate text-xs text-slate-400">{agent?.tagline}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="text-xl text-slate-400 hover:text-slate-100">×</button>
        </header>
        {tabs.length > 1 && (
          <nav className="flex gap-1 border-b border-white/10 px-2 py-2">
            {tabs.map((t) => (
              <button key={t.id} type="button" onClick={() => setMode(t.id)}
                className={`rounded-lg px-3 py-1 text-sm font-semibold ${mode === t.id ? "bg-sky-400 text-slate-950" : "text-slate-300 hover:bg-slate-800"}`}>{t.label}</button>
            ))}
          </nav>
        )}

        <div className="min-h-[14rem] flex-1 overflow-y-auto px-4 py-3 text-sm">
          {mode === "talk" && (
            <div className="space-y-2">
              {history.length === 0 && <p className="text-slate-400">{demo ? "" : "Say hello. "}{demo ? "Ask one of the questions below." : `${agent?.title} remembers your conversations.`}</p>}
              {history.length > 0 && (
                <div className="text-right"><button type="button" disabled={busy} onClick={clearTalk} className="text-xs text-slate-400 hover:text-slate-200 hover:underline">Clear conversation</button></div>
              )}
              {history.map((t, i) => (
                <div key={i} className={t.role === "user" ? "ml-8" : "mr-8"}>
                  <p className={`whitespace-pre-wrap rounded-xl px-3 py-2 ${t.role === "user" ? "bg-sky-500/20" : "bg-slate-800"}`}>{t.content}</p>
                  {t.sources && t.sources.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1 px-1 text-xs">
                      <span className="text-slate-500">From the web:</span>
                      {t.sources.map((s) => (
                        <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" className="max-w-[14rem] truncate rounded bg-slate-800 px-1.5 py-0.5 text-sky-300 hover:underline" title={s.url}>{s.title}</a>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {mode === "call" && (
            <div className="space-y-2">
              {!callId ? (
                <div className="space-y-3">
                  <p className="text-slate-300">You play the caller. The Secretary answers {owner ? `${owner}'s` : "your"} line and decides what to do: put you through, take a message, ask to be put on Do Not Call, or hang up on a scam.</p>
                  <p className="text-xs text-slate-400">Try: a family member, the pharmacy, a car-warranty pitch, or &ldquo;this is Medicare, we need your number to send your new card.&rdquo;</p>
                  <label className="block text-xs text-slate-400">Caller ID (optional)
                    <input value={callerId} onChange={(e) => setCallerId(e.target.value)} placeholder="Unknown number"
                      className="mt-1 w-full rounded-lg bg-slate-800 px-3 py-2 text-slate-100 outline-none ring-1 ring-white/10 focus:ring-sky-400" />
                  </label>
                  <button type="button" disabled={busy} onClick={startCall} className="w-full rounded-xl bg-emerald-400 py-3 text-base font-bold text-slate-950">{busy ? "Ringing..." : "Call"}</button>
                </div>
              ) : (
                <>
                  {callTurns.map((t, i) => (
                    <p key={i} className={`rounded-xl px-3 py-2 ${t.from === "caller" ? "ml-8 bg-sky-500/20" : "mr-8 bg-slate-800"}`}>
                      <span className="mb-0.5 block text-[10px] uppercase tracking-wide text-slate-400">{t.from === "caller" ? "You (caller)" : "Secretary"}</span>{t.text}
                    </p>
                  ))}
                  {outcome && (
                    <div className={`rounded-xl px-3 py-2 ${OUTCOME[outcome.action]?.tone ?? "bg-slate-700"}`}>
                      <b>{OUTCOME[outcome.action]?.label ?? outcome.action}</b>
                      <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] uppercase ${CATEGORY_TONE[outcome.category] ?? ""}`}>{outcome.category}</span>
                      {outcome.summary && <p className="mt-1 text-xs opacity-90">{outcome.summary}</p>}
                      <button type="button" onClick={() => { setCallId(null); setOutcome(null); }} className="mt-2 text-xs underline">New call</button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {mode === "messages" && (
            <div className="space-y-2">
              {calls.length === 0 && <p className="text-slate-400">No calls yet. Practice one to see how the Secretary logs it.</p>}
              {calls.map((c) => (
                <details key={c.id} className="rounded-xl bg-slate-800 px-3 py-2">
                  <summary className="cursor-pointer list-none">
                    <span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] uppercase ${CATEGORY_TONE[c.category ?? "unknown"] ?? ""}`}>{c.category ?? "…"}</span>
                    <b>{c.callerName || c.callerId || "Unknown caller"}</b>
                    <span className="ml-2 text-xs text-slate-400">{new Date(c.startedAt).toLocaleString()}</span>
                    <p className="mt-1 text-slate-300">{c.summary || (c.endedAt ? "" : "Call in progress")}</p>
                    {c.callbackNumber && <p className="text-xs text-slate-400">Call back: {c.callbackNumber}</p>}
                  </summary>
                  <div className="mt-2 space-y-1 border-t border-white/10 pt-2 text-xs text-slate-300">
                    {c.transcript.map((t, i) => <p key={i}><b>{t.from === "caller" ? "Caller" : "Secretary"}:</b> {t.text}</p>)}
                  </div>
                </details>
              ))}
            </div>
          )}

          {mode === "contacts" && (
            <div className="space-y-2">
              <p className="text-slate-400">People on this list ring straight through to {owner || "you"}. Everyone else is screened.</p>
              {contacts.map((c, i) => (
                <div key={i} className="flex gap-1">
                  {(["name", "relation", "phone"] as const).map((f) => (
                    <input key={f} value={c[f] ?? ""} placeholder={f === "name" ? "Name" : f === "relation" ? "Relation" : "Phone"}
                      onChange={(e) => setContacts((cs) => cs.map((x, j) => (j === i ? { ...x, [f]: e.target.value } : x)))}
                      className={`${f === "name" ? "flex-[2]" : "flex-1"} min-w-0 rounded-lg bg-slate-800 px-2 py-1.5 outline-none ring-1 ring-white/10 focus:ring-sky-400`} />
                  ))}
                  <button type="button" aria-label="Remove" onClick={() => setContacts((cs) => cs.filter((_, j) => j !== i))} className="px-2 text-slate-400 hover:text-red-300">×</button>
                </div>
              ))}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setContacts((cs) => [...cs, { name: "" }])} className="rounded-lg px-3 py-1.5 ring-1 ring-white/10 hover:bg-slate-800">Add contact</button>
                <button type="button" disabled={busy} onClick={saveContacts} className="rounded-lg bg-sky-400 px-3 py-1.5 font-semibold text-slate-950">Save</button>
              </div>
            </div>
          )}
          {error && <p className="mt-2 text-red-300">{error}</p>}
          <div ref={bottom} />
        </div>

        {demo && suggestions.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-white/10 p-3 text-sm">
            {suggestions.map((x) => (
              <button key={x.label} type="button" disabled={busy} onClick={() => (mode === "talk" ? sendTalk(x.line) : sendCaller(x.line))}
                className="rounded-lg bg-slate-800 px-3 py-2 text-left hover:bg-slate-700 disabled:opacity-40">{x.label}</button>
            ))}
          </div>
        )}
        {((mode === "talk" && !demo) || (mode === "call" && callId && !outcome)) && (
          <form className="flex items-center gap-2 border-t border-white/10 p-3" onSubmit={(e) => { e.preventDefault(); if (mode === "talk") sendTalk(); else sendCaller(); }}>
            {mode === "call" && (
              <>
                <button type="button" onClick={toggleMic} title="Speak" className={`rounded-full px-3 py-2 ${listening ? "bg-red-500 text-white" : "ring-1 ring-white/10"}`}>🎤</button>
                <button type="button" onClick={() => setSpeak((s) => !s)} title="Read replies aloud" className="rounded-full px-3 py-2 ring-1 ring-white/10">{speak ? "🔊" : "🔈"}</button>
              </>
            )}
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={mode === "call" ? "Say something as the caller…" : `Message the ${agent?.title?.toLowerCase() ?? "agent"}…`}
              className="min-w-0 flex-1 rounded-xl bg-slate-800 px-3 py-2 outline-none ring-1 ring-white/10 focus:ring-sky-400" />
            <button type="submit" disabled={busy || !input.trim()} className="rounded-xl bg-sky-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">{busy ? "…" : "Send"}</button>
          </form>
        )}
      </div>
    </div>
  );
}
