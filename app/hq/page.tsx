"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import UnityCanvas, { UnityCanvasHandle, UnityUiEvent } from "@/components/UnityCanvas";
import MemberPicker, { PublicMember } from "@/components/MemberPicker";
import AgentPanel, { AgentMode } from "@/components/AgentPanel";
import WorkOrderPanel, { StageEvent, WorkTab } from "@/components/WorkOrderPanel";

// Stage 1: Simgentic HQ. Boots the same Unity build as the home page, switches it to the HQ
// scene and hands it the city manifest (from /api/city). Unity announces "ready" once per
// scene: the first time we request the HQ scene, the second time the HQ is live.
//
// The Sims HUD talks back through onUiEvent (unity-bridge/HostBridge.cs):
//   autonomy.set  pause|play|fast  → remembered in localStorage, restored on the next visit
//   chat.open     <chat id>        → a link to the conversation on claude.ai
//   city.refresh                   → re-fetch /api/city and push it to Unity
//   nav.classic                    → back to the agent room (/)
//   agent.call | agent.talk | agent.messages | agent.contacts  <agent kind>
//                                  → the agent panel (components/AgentPanel.tsx)
//   work.open | work.history | work.trust  <agent id>
//                                  → work orders: the agent pipeline (components/WorkOrderPanel.tsx).
//                                    Each stage goes back to Unity (SetAgentStage) so the agent's
//                                    Sim walks to that stage's station; spend updates the funds bar.
//
// Household members (lib/household.ts): "Who's playing?" picks one; Unity gets it (SetMember) on
// every scene load, so each member's rooms and agents stay their own.
const HQ_SCENE = "Simgentic_HQ";
const AUTONOMY_KEY = "simgentic.autonomy";
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function HQPage() {
  const router = useRouter();
  const unity = useRef<UnityCanvasHandle>(null);
  const manifest = useRef<string | null>(null);
  const readyCount = useRef(0);
  const [status, setStatus] = useState("Loading the city...");
  const [error, setError] = useState<string | null>(null);
  const [chatLink, setChatLink] = useState<string | null>(null);
  const [members, setMembers] = useState<PublicMember[]>([]);
  const [member, setMember] = useState<PublicMember | null>(null);
  const [picking, setPicking] = useState(false);
  const [panel, setPanel] = useState<{ kind: string; mode: AgentMode } | null>(null);
  const [work, setWork] = useState<{ agentId: string; tab: WorkTab } | null>(null);
  const memberRef = useRef<PublicMember | null>(null);

  // Funds bar: pipeline spend this month against the budget. Billing isn't linked yet.
  const pushFunds = useCallback(() => {
    if (!memberRef.current) return;
    fetch("/api/work?funds=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j && readyCount.current > 0) {
          unity.current?.sendMessage("BridgeReceiver", "SetFunds", JSON.stringify({ spentUsd: j.spentUsd, budgetUsd: j.budgetUsd, linked: false }));
        }
      })
      .catch(() => {});
  }, []);

  const onStage = useCallback((e: StageEvent) => {
    unity.current?.sendMessage("BridgeReceiver", "SetAgentStage", JSON.stringify({
      agentId: e.agentId, stage: e.stage, status: e.status, note: e.note, waitingFor: e.waitingFor ?? "", pass: e.pass ?? true, quiet: !!e.quiet,
    }));
  }, []);

  const pushMember = useCallback(() => {
    const m = memberRef.current;
    if (m && readyCount.current > 0) {
      unity.current?.sendMessage("BridgeReceiver", "SetMember", JSON.stringify({ id: m.id, name: m.name }));
    }
  }, []);

  useEffect(() => {
    fetch("/api/household", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        setMembers(j.members ?? []);
        if (j.current) { setMember(j.current); memberRef.current = j.current; pushFunds(); }
        else setPicking(true);
      })
      .catch(() => setPicking(true));
  }, [pushFunds]);

  const pushManifest = useCallback(() => {
    if (manifest.current && readyCount.current > 0) {
      unity.current?.sendMessage("BridgeReceiver", "SetCityManifest", manifest.current);
    }
  }, []);

  const loadCity = useCallback(() => {
    return fetch("/api/city", { cache: "no-store" })
      .then(async (r) => {
        if (r.status === 404) {
          throw new Error("No city data yet. Run: npm run city:import, then npm run city:plan");
        }
        if (!r.ok) throw new Error(`City data failed to load (${r.status}).`);
        manifest.current = await r.text();
        pushManifest();
      })
      .catch((e: Error) => setError(e.message));
  }, [pushManifest]);

  useEffect(() => {
    loadCity();
  }, [loadCity]);

  const onReady = useCallback(() => {
    readyCount.current += 1;
    pushMember(); // before any scene that keys storage by member
    pushManifest(); // held by BridgeReceiver until the tower exists
    pushFunds();
    if (readyCount.current === 1) {
      unity.current?.sendMessage("BridgeReceiver", "LoadScene", HQ_SCENE);
      setStatus("Opening HQ...");
    } else {
      setStatus("");
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(AUTONOMY_KEY) : null;
      if (saved === "pause" || saved === "play" || saved === "fast") {
        unity.current?.sendMessage("BridgeReceiver", "SetAutonomy", saved);
      }
    }
  }, [pushManifest, pushMember, pushFunds]);

  const onUiEvent = useCallback(
    (e: UnityUiEvent) => {
      switch (e.action) {
        case "autonomy.set":
          if (e.value === "pause" || e.value === "play" || e.value === "fast") {
            window.localStorage.setItem(AUTONOMY_KEY, e.value);
          }
          break;
        case "chat.open":
          // A link, not window.open: Unity's click reaches us outside the browser's user gesture,
          // so a pop-up would be blocked.
          if (e.value && CHAT_ID.test(e.value)) setChatLink(`https://claude.ai/chat/${e.value}`);
          break;
        case "city.refresh":
          setError(null);
          loadCity();
          break;
        case "nav.classic":
          router.push("/");
          break;
        case "agent.call":
        case "agent.talk":
        case "agent.messages":
        case "agent.contacts":
          if (e.value) setPanel({ kind: e.value, mode: e.action.slice("agent.".length) as AgentMode });
          break;
        case "work.open":
        case "work.history":
        case "work.trust":
          if (e.value) {
            setPanel(null);
            setWork({ agentId: e.value, tab: e.action === "work.open" ? "order" : (e.action.slice("work.".length) as WorkTab) });
          }
          break;
      }
    },
    [loadCity, router],
  );

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-slate-950">
      <UnityCanvas
        ref={unity}
        buildPath="/unity/Build"
        buildName="sprite-agent"
        compression="unityweb"
        onReady={onReady}
        onUiEvent={onUiEvent}
        onError={(m) => setError(m)}
      />
      {(status || error) && (
        <div className="pointer-events-none absolute left-3 top-3 max-w-[90vw] rounded-md bg-slate-900/80 px-3 py-2 text-xs">
          {error ? <span className="text-red-300">{error}</span> : <span className="text-slate-300">{status}</span>}
        </div>
      )}
      {member && !picking && (
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="absolute left-1/2 top-2 z-10 -translate-x-1/2 rounded-full bg-slate-900/80 px-3 py-1 text-xs text-slate-200 ring-1 ring-white/10 hover:bg-slate-800"
          title="Switch household member"
        >
          Playing as <b>{member.name}</b>
        </button>
      )}
      {work && (
        <WorkOrderPanel key={work.agentId} agentId={work.agentId} tab={work.tab} onClose={() => setWork(null)} onEvent={onStage} onSpend={pushFunds} />
      )}
      {panel && <AgentPanel kind={panel.kind} mode={panel.mode} onClose={() => setPanel(null)} />}
      {picking && (
        <MemberPicker
          members={members}
          current={member}
          onClose={() => setPicking(false)}
          onChosen={(m) => {
            const switched = memberRef.current && memberRef.current.id !== m.id;
            setMember(m);
            memberRef.current = m;
            setPicking(false);
            // A different person: reload so every scene starts from their own data.
            if (switched) window.location.reload();
            else { pushMember(); pushFunds(); }
          }}
        />
      )}
      {chatLink && (
        <div className="absolute bottom-6 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full bg-slate-900/95 px-4 py-2 text-sm text-slate-100 shadow-lg ring-1 ring-white/10">
          <a href={chatLink} target="_blank" rel="noopener noreferrer" className="font-semibold text-sky-300 underline" onClick={() => setChatLink(null)}>
            Open the chat on claude.ai ↗
          </a>
          <button type="button" aria-label="Dismiss" className="text-slate-400 hover:text-slate-200" onClick={() => setChatLink(null)}>
            ×
          </button>
        </div>
      )}
    </main>
  );
}
