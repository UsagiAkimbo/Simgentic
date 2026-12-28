"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import UnityCanvas, { UnityCanvasHandle, UnityUiEvent } from "@/components/UnityCanvas";
import MemberPicker, { PublicMember } from "@/components/MemberPicker";
import AccountPanel from "@/components/AccountPanel";
import AgentPanel, { AgentMode } from "@/components/AgentPanel";
import AgentPicker, { KindCard } from "@/components/AgentPicker";
import LifePanel from "@/components/LifePanel";
import UsagePanel from "@/components/UsagePanel";
import BuyPanel from "@/components/BuyPanel";
import PhonePanel from "@/components/PhonePanel";
import CabinetPanel from "@/components/CabinetPanel";
import MeetingRoomPanel from "@/components/MeetingRoomPanel";
import WorkOrderPanel, { StageEvent, WorkTab } from "@/components/WorkOrderPanel";
import { EDITION } from "@/lib/edition";
import DemoWelcome from "@/components/DemoWelcome";
import { JOBS } from "@/lib/demo/content";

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
//   rooms.save | rooms.occupants   the Rooms district changed: stored per member (app/api/rooms)
//   agent.hire                     → the agent picker: hiring adds a furnished default room
//   agent.hire.kind <agent kind>   → hire that agent directly (tapping a grey, unhired agent)
//   life.visit {agentId, venue, partner}
//                                  → a hired agent reached a place in the town (Unity's
//                                    AgentRoutine): run that place's skill activity if needed
//   agency.meeting <floor>         → the Agency meeting room: a goal for the whole team
//   life.settings                  → agent life & the household's daily growth budget
//   usage.open                     → Usage & credits: this month's spend, budget, credits (lib/usage.ts)
//   buy.open                       → Buy mode in the Rooms: place objects that give agents abilities
//   object.open <object>:<agent>   → a placed object's panel (the telephone → the phone line;
//                                    a filing cabinet or easel → its drawers, CabinetPanel)
// Placed objects go to Unity (SetDeployed) so they appear on the agents' desks.
//   work.open | work.history | work.trust  <agent id>
//                                  → work orders: the agent pipeline (components/WorkOrderPanel.tsx).
//                                    Each stage goes back to Unity (SetAgentStage) so the agent's
//                                    Sim walks to that stage's station; spend updates the funds bar.
//
// Household members (lib/household.ts): "Who's playing?" picks one; Unity gets it (SetMember) on
// every scene load, so each member's rooms and agents stay their own.
//
// Editions (lib/edition.ts): the website ("web") is single agents only. It skips the city, tells
// Unity to hide the ways into it (SetEdition), and opens the member's rooms once their room data
// has arrived, because the Rooms scene reads it when it loads. "desktop" opens the HQ city as before.
const HQ_SCENE = "Simgentic_HQ";
const WEB = EDITION === "web";
const AUTONOMY_KEY = "simgentic.autonomy";
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Demo (app/demo): the same office on an in-browser backend. While nobody is using a panel, hired
// agents get on with the sample jobs (demoShift), so there is always something to watch.
const DEMO_JOB = JOBS[0];

export default function Office({ demo = false }: { demo?: boolean }) {
  const router = useRouter();
  const unity = useRef<UnityCanvasHandle>(null);
  const manifest = useRef<string | null>(null);
  const readyCount = useRef(0);
  const [status, setStatus] = useState(WEB ? "Loading your rooms..." : "Loading the city...");
  const enteredRooms = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [chatLink, setChatLink] = useState<string | null>(null);
  const [members, setMembers] = useState<PublicMember[]>([]);
  const [member, setMember] = useState<PublicMember | null>(null);
  const [picking, setPicking] = useState(false);
  const [account, setAccount] = useState(false);
  const [panel, setPanel] = useState<{ kind: string; mode: AgentMode } | null>(null);
  const [work, setWork] = useState<{ agentId: string; tab: WorkTab; job?: string } | null>(null);
  const [welcome, setWelcome] = useState(false);
  const [inRooms, setInRooms] = useState(false);
  const memberRef = useRef<PublicMember | null>(null);
  const [hiring, setHiring] = useState<{ kinds: KindCard[]; first: boolean; message: string | null } | null>(null);
  const [hireBusy, setHireBusy] = useState(false);
  const [meeting, setMeeting] = useState<number | null>(null);
  const [cabinet, setCabinet] = useState<{ object: "filing-cabinet" | "easel"; agent: string } | null>(null);
  const [life, setLife] = useState(false);
  const [usage, setUsage] = useState(false);
  const [buy, setBuy] = useState(false);
  const [phone, setPhone] = useState(false);
  const [kinds, setKinds] = useState<KindCard[]>([]);
  const [autonomy, setAutonomy] = useState("play");
  const [lastActivity, setLastActivity] = useState<string | null>(null);
  const lifeBusy = useRef(false);

  // Escape closes whatever is open on top of the game.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setAccount(false); setPanel(null); setWork(null); setMeeting(null); setCabinet(null);
      setLife(false); setUsage(false); setBuy(false); setPhone(false); setChatLink(null);
      setWelcome(false);
      setHiring((h) => (h?.first ? h : null)); // the first-agent choice is remembered, so it needs its own button
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const saved = demo ? null : window.localStorage.getItem(AUTONOMY_KEY);
    if (saved) setAutonomy(saved);
  }, [demo]);

  const pushNeeds = useCallback(() => {
    if (!memberRef.current || readyCount.current === 0) return;
    fetch("/api/growth?status=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) return;
        const agents = (j.agents ?? []).map((a: { agentId: string; needs: { energy: number; memory: number; practice: number; teamwork: number | null } }) => ({
          agentId: a.agentId, energy: a.needs.energy, memory: a.needs.memory, practice: a.needs.practice, teamwork: a.needs.teamwork ?? -1,
        }));
        unity.current?.sendMessage("BridgeReceiver", "SetAgentNeeds", JSON.stringify({ agents }));
      })
      .catch(() => {});
  }, []);


  // Rooms: send the member's kit save and occupants before any Rooms scene loads. A member with
  // no agents yet is asked to choose one (once per browser, until they hire).
  const sendRooms = useCallback((j: { member: string; save: string; occupants: string; defaults?: string }) => {
    unity.current?.sendMessage("BridgeReceiver", "SetRooms", JSON.stringify({ member: j.member, save: j.save, occupants: j.occupants, defaults: j.defaults ?? "" }));
  }, []);
  const pushDeployed = useCallback(() => {
    if (!memberRef.current || readyCount.current === 0) return;
    fetch("/api/objects", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && unity.current?.sendMessage("BridgeReceiver", "SetDeployed", JSON.stringify({ items: j.placed ?? [] })))
      .catch(() => {});
  }, []);
  const pushRooms = useCallback(() => {
    const m = memberRef.current;
    if (!m || readyCount.current === 0) return;
    fetch("/api/rooms", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) return;
        sendRooms(j);
        setKinds(j.kinds ?? []);
        const none = !(j.kinds as KindCard[]).some((k) => k.hired);
        const asked = window.localStorage.getItem(`sg.picker.${m.id}`);
        if (none && !asked) setHiring({ kinds: j.kinds, first: true, message: null });
      })
      .catch(() => {});
  }, [sendRooms]);
  const openHire = useCallback(() => {
    fetch("/api/rooms", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setHiring({ kinds: j.kinds, first: false, message: null }))
      .catch(() => {});
  }, []);
  // Website: fetch the member's rooms, hand them to Unity, then open the Rooms scene (once).
  const enterRooms = useCallback(() => {
    const m = memberRef.current;
    if (!WEB || !m || readyCount.current === 0 || enteredRooms.current) return;
    enteredRooms.current = true;
    setStatus("Opening your rooms...");
    fetch("/api/rooms", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j) {
          sendRooms(j);
          setKinds(j.kinds ?? []);
          const none = !(j.kinds as KindCard[]).some((k) => k.hired);
          if (none && !window.localStorage.getItem(`sg.picker.${m.id}`)) setHiring({ kinds: j.kinds, first: true, message: null });
        }
        unity.current?.sendMessage("BridgeReceiver", "OpenRooms", "");
      })
      .catch(() => { enteredRooms.current = false; setError("Couldn't load your rooms. Reload the page to try again."); });
  }, [sendRooms]);

  const hire = useCallback(async (kind: string) => {
    setHireBusy(true);
    try {
      const r = await fetch("/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "hire", kind }) });
      const j = await r.json();
      if (!r.ok) { setHiring((h) => h && { ...h, message: j.error ?? "Couldn't hire that agent." }); return; }
      if (memberRef.current) window.localStorage.setItem(`sg.picker.${memberRef.current.id}`, "1");
      sendRooms(j);
      if (!j.placed) { setHiring((h) => h && { ...h, kinds: j.kinds, message: j.reason }); return; }
      setHiring(null);
      unity.current?.sendMessage("BridgeReceiver", "OpenRooms", "");
    } finally {
      setHireBusy(false);
    }
  }, [sendRooms]);

  // Funds bar: the household's API spend this month (lib/usage.ts) against its monthly budget,
  // plus estimated credits left when the owner has entered a balance.
  // Weather at home (app/api/weather, National Weather Service): agents glance out the window or
  // up at the sky now and then and show it. Refreshed every 15 minutes while the page is open.
  const pushWeather = useCallback(() => {
    fetch("/api/weather", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const w = j?.now;
        if (readyCount.current > 0) unity.current?.sendMessage("BridgeReceiver", "SetWeather", JSON.stringify(w
          ? { known: true, tempF: w.tempF ?? -999, summary: w.summary ?? "", icon: w.icon ?? "", daytime: !!w.daytime, alert: (w.alerts ?? [])[0] ?? "" }
          : { known: false, tempF: -999, summary: "", icon: "", daytime: true, alert: "" }));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!member) return;
    pushWeather(); // the first push (on Unity ready) can come before anyone is playing
    const t = setInterval(pushWeather, 15 * 60 * 1000);
    return () => clearInterval(t);
  }, [member, pushWeather]);

  const pushFunds = useCallback(() => {
    if (!memberRef.current) return;
    fetch("/api/work?funds=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j && readyCount.current > 0) {
          unity.current?.sendMessage("BridgeReceiver", "SetFunds", JSON.stringify({
            spentUsd: j.spentUsd, budgetUsd: j.budgetUsd, linked: true, creditsLeftUsd: j.creditsLeftUsd ?? -1,
          }));
        }
      })
      .catch(() => {});
  }, []);

  const onStage = useCallback((e: StageEvent) => {
    unity.current?.sendMessage("BridgeReceiver", "SetAgentStage", JSON.stringify({
      agentId: e.agentId, stage: e.stage, status: e.status, note: e.note, waitingFor: e.waitingFor ?? "", pass: e.pass ?? true, quiet: !!e.quiet,
    }));
  }, []);

  // Agent life on the website: Unity's town drives it. When a hired agent reaches the Apartment,
  // Library, Gym or Coffee Shop (life.visit), that place's activity runs if the agent needs it.
  const visit = useCallback(async (raw: string) => {
    if (autonomy !== "play" && autonomy !== "fast") return;
    if (document.visibilityState !== "visible" || lifeBusy.current) return;
    let v: { agentId?: string; venue?: string; partner?: string };
    try { v = JSON.parse(raw); } catch { return; }
    if (!v.agentId || !v.venue) return;
    lifeBusy.current = true;
    try {
      const res = await fetch("/api/growth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "visit", agentId: v.agentId, venue: v.venue, partner: v.partner || undefined }) });
      const j = await res.json().catch(() => ({}));
      const o = j?.outcome;
      if (!o) return;
      unity.current?.sendMessage("BridgeReceiver", "SetAgentActivity", JSON.stringify({ agentId: o.agentId, activity: o.activity, partner: o.partner ?? "", phase: "done", summary: `${o.name}: ${o.summary}` }));
      const learned = (o.lessons ?? []).filter((l: { state: string }) => l.state !== "rejected").length;
      setLastActivity(`${o.name}: ${o.summary}${learned ? ` (${learned} new lesson${learned > 1 ? "s" : ""})` : ""}`);
      pushNeeds();
      if (o.usd > 0) pushFunds();
    } catch { /* the next visit tries again */ } finally {
      lifeBusy.current = false;
    }
  }, [autonomy, pushNeeds, pushFunds]);

  // Agent life in the desktop city: while it's open, visible and the clock isn't paused, now and
  // then the neediest agent rests, studies, practises or huddles (lib/growth), within the daily budget.
  useEffect(() => {
    if (WEB || !member || (autonomy !== "play" && autonomy !== "fast")) return;
    const every = autonomy === "fast" ? 45_000 : 90_000;
    const tick = async () => {
      if (lifeBusy.current || document.visibilityState !== "visible" || readyCount.current < 2) return;
      lifeBusy.current = true;
      try {
        const next = await fetch("/api/growth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "next" }) }).then((r) => r.json());
        const c = next?.choice;
        if (!c) return;
        const activity = (phase: string, summary = "") =>
          unity.current?.sendMessage("BridgeReceiver", "SetAgentActivity", JSON.stringify({ agentId: c.agentId, activity: c.activity, partner: c.partner ?? "", phase, summary }));
        activity("start");
        const res = await fetch("/api/growth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "run", agentId: c.agentId, activity: c.activity, partner: c.partner }) });
        const j = await res.json().catch(() => ({}));
        const o = j?.outcome;
        activity("done", o ? `${o.name}: ${o.summary}` : "");
        if (o) {
          const learned = (o.lessons ?? []).filter((l: { state: string }) => l.state !== "rejected").length;
          setLastActivity(`${o.name}: ${o.summary}${learned ? ` (${learned} new lesson${learned > 1 ? "s" : ""})` : ""}`);
          pushNeeds();
          if (o.usd > 0) pushFunds();
        }
      } catch { /* try again next tick */ } finally {
        lifeBusy.current = false;
      }
    };
    const t = setInterval(tick, every);
    return () => clearInterval(t);
  }, [member, autonomy, pushNeeds, pushFunds]);

  // The demo's working day: every so often a hired agent does a sample job, quietly, station by station.
  const overlay = welcome || Boolean(panel || work || cabinet || hiring || usage || buy || life || account);
  const quiet = useRef(true);
  useEffect(() => { quiet.current = !overlay && autonomy !== "pause"; }, [overlay, autonomy]);
  useEffect(() => {
    if (!demo || !inRooms) return;
    let off = false;
    let next = 0;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const free = async () => { while (!off && (!quiet.current || document.visibilityState !== "visible")) await pause(1000); };
    (async () => {
      await pause(2500);
      while (!off) {
        await free();
        const rooms = await fetch("/api/rooms").then((r) => r.json());
        const hired = (rooms.kinds as KindCard[]).filter((k) => k.hired).map((k) => k.id);
        const jobs = JOBS.filter((j) => hired.includes(j.agent));
        if (off || !jobs.length) { await pause(5000); continue; }
        // Two agents at once when there are two to spare.
        const first = jobs[next % jobs.length];
        const second = jobs.find((j) => j.agent !== first.agent);
        next += 1;
        await Promise.all([first, second].map(async (j, i) => {
          if (!j) return;
          await pause(i * 3500);
          const at = (stage: StageEvent["stage"], note: string, extra: Partial<StageEvent> = {}) =>
            onStage({ type: "stage", taskId: `shift-${j.id}`, agentId: `kind:${j.agent}`, stage, status: "running", note, quiet: true, ...extra });
          for (const [stage, note, ms] of [["brief", "", 4000], ["premise", "", 5000], ["build", "", 7000], ["verify", "Under review", 5000], ["verify", "Passed review", 2500]] as const) {
            if (off) return;
            at(stage, note);
            await pause(ms);
          }
          if (!off) at("done", `${kindTitle(rooms.kinds, j.agent)}: ${j.title.toLowerCase()}, done.`, { status: "done", quiet: !quiet.current });
        }));
        await pause(9000);
      }
    })().catch(() => {});
    return () => { off = true; };
  }, [demo, inRooms, onStage]);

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
        if (j.current) { setMember(j.current); memberRef.current = j.current; pushFunds(); enterRooms(); }
        else setPicking(true);
      })
      .catch(() => setPicking(true));
  }, [pushFunds, enterRooms]);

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
    if (!WEB) loadCity();
  }, [loadCity]);

  const onReady = useCallback(() => {
    readyCount.current += 1;
    pushMember(); // before any scene that keys storage by member
    pushManifest(); // held by BridgeReceiver until the tower exists
    pushFunds();
    pushRooms();
    pushNeeds();
    pushDeployed();
    pushWeather();
    if (readyCount.current === 1 && WEB) {
      unity.current?.sendMessage("BridgeReceiver", "SetEdition", demo ? "demo" : "web");
      if (memberRef.current) enterRooms();
      else setStatus("Choose who's playing to open your rooms.");
    } else if (readyCount.current === 1) {
      unity.current?.sendMessage("BridgeReceiver", "LoadScene", HQ_SCENE);
      setStatus("Opening HQ...");
    } else {
      setStatus("");
      setInRooms(true);
      if (demo && readyCount.current === 2) setWelcome(true);
      const saved = typeof window !== "undefined" && !demo ? window.localStorage.getItem(AUTONOMY_KEY) : null;
      if (saved === "pause" || saved === "play" || saved === "fast") {
        unity.current?.sendMessage("BridgeReceiver", "SetAutonomy", saved);
      }
    }
  }, [demo, pushManifest, pushMember, pushFunds, pushRooms, pushNeeds, pushDeployed, pushWeather, enterRooms]);

  // The demo has no phone line to set up, so the telephone starts a practice call.
  const openPhone = useCallback(() => { if (demo) setPanel({ kind: "secretary", mode: "call" }); else setPhone(true); }, [demo]);

  const onUiEvent = useCallback(
    (e: UnityUiEvent) => {
      switch (e.action) {
        case "autonomy.set":
          if (e.value === "pause" || e.value === "play" || e.value === "fast") {
            if (!demo) window.localStorage.setItem(AUTONOMY_KEY, e.value);
            setAutonomy(e.value);
          }
          break;
        case "chat.open":
          if (WEB) break; // claude.ai chats belong to the city (desktop)
          // A link, not window.open: Unity's click reaches us outside the browser's user gesture,
          // so a pop-up would be blocked.
          if (e.value && CHAT_ID.test(e.value)) setChatLink(`https://claude.ai/chat/${e.value}`);
          break;
        case "city.refresh":
          if (WEB) break;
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
        case "rooms.save":
          if (e.value) fetch("/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "save", save: e.value }) }).catch(() => {});
          break;
        case "rooms.occupants":
          if (e.value) fetch("/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "occupants", occupants: e.value }) }).catch(() => {});
          break;
        case "agency.meeting":
          if (!WEB && e.value && /^\d+$/.test(e.value)) { setPanel(null); setWork(null); setMeeting(Number(e.value)); }
          break;
        case "life.settings":
          setLife(true);
          break;
        case "usage.open":
          setPanel(null); setWork(null); setLife(false); setUsage(true);
          break;
        case "buy.open":
          setPanel(null); setWork(null); setBuy(true);
          break;
        case "object.open":
          if (e.value?.startsWith("telephone:")) { setPanel(null); setWork(null); setBuy(false); openPhone(); }
          else if (e.value && /^(filing-cabinet|easel):[a-z-]+$/.test(e.value)) {
            const [object, agent] = e.value.split(":");
            setPanel(null); setWork(null); setBuy(false); setCabinet({ object: object as "filing-cabinet" | "easel", agent });
          }
          break;
        case "agent.hire":
          openHire();
          break;
        case "agent.hire.kind":
          if (e.value) hire(e.value);
          break;
        case "life.visit":
          if (e.value) visit(e.value);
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
    [demo, loadCity, router, openHire, openPhone, hire, visit],
  );

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-slate-950">
      <UnityCanvas
        ref={unity}
        buildPath={WEB ? "/unity/Web" : "/unity/Build"} // the website's build has only the Rooms (unity-editor/SimgenticWebGLBuild.cs)
        buildName="sprite-agent"
        compression="unityweb"
        onReady={onReady}
        onUiEvent={onUiEvent}
        onError={(m) => setError(m)}
      />
      {(status || error) && (
        <div className="pointer-events-none absolute left-3 top-14 max-w-[90vw] rounded-md bg-slate-900/80 px-3 py-2 text-xs">
          {error ? <span className="text-red-300">{error}</span> : <span className="text-slate-300">{status}</span>}
        </div>
      )}
      {member && !picking && (
        <button
          type="button"
          onClick={() => setAccount(true)}
          className="absolute left-3 top-3 z-10 max-w-[40vw] truncate rounded-full bg-slate-900/90 px-4 py-2 text-sm font-semibold text-slate-100 ring-1 ring-white/10 hover:bg-slate-800"
          aria-label={demo ? "Demo menu and help" : `${member.name}: account, help and sign out`}
        >
          {member.name}{demo ? " · Demo" : ""} ▾
        </button>
      )}
      {work && (
        <WorkOrderPanel key={work.agentId} agentId={work.agentId} tab={work.tab} job={work.job} onClose={() => setWork(null)} onEvent={onStage} onSpend={pushFunds} />
      )}
      {meeting !== null && (
        <MeetingRoomPanel floor={meeting} onClose={() => setMeeting(null)} onEvent={onStage} onSpend={pushFunds}
          onOpenWork={(agentId) => { setMeeting(null); setWork({ agentId, tab: "order" }); }} />
      )}
      {usage && <UsagePanel onClose={() => setUsage(false)} onChanged={pushFunds} />}
      {buy && (
        <BuyPanel kinds={kinds} onClose={() => setBuy(false)} onChanged={pushDeployed}
          onOpenObject={(object) => { setBuy(false); if (object === "telephone") openPhone(); }} />
      )}
      {cabinet && (
        <CabinetPanel object={cabinet.object} agent={cabinet.agent} title={kinds.find((k) => k.id === cabinet.agent)?.title ?? "Agent"}
          onClose={() => setCabinet(null)} onSpend={pushFunds} />
      )}
      {phone && <PhonePanel onClose={() => setPhone(false)} onOpenMessages={() => { setPhone(false); setPanel({ kind: "secretary", mode: "messages" }); }} />}
      {life && <LifePanel autonomy={autonomy} lastActivity={lastActivity} onClose={() => setLife(false)} onHomeChanged={pushWeather} />}
      {hiring && (
        <AgentPicker
          kinds={hiring.kinds}
          first={hiring.first}
          busy={hireBusy}
          message={hiring.message}
          onHire={hire}
          onVisit={() => { setHiring(null); unity.current?.sendMessage("BridgeReceiver", "OpenRooms", ""); }}
          onClose={() => {
            if (memberRef.current) window.localStorage.setItem(`sg.picker.${memberRef.current.id}`, "1");
            setHiring(null);
          }}
        />
      )}
      {panel && <AgentPanel kind={panel.kind} mode={panel.mode} onClose={() => setPanel(null)} />}
      {account && member && <AccountPanel name={member.name} onClose={() => setAccount(false)} onSwitch={() => { setAccount(false); setPicking(true); }} />}
      {welcome && (
        <DemoWelcome
          onJob={() => { setWelcome(false); setWork({ agentId: `kind:${DEMO_JOB.agent}`, tab: "order", job: DEMO_JOB.brief }); }}
          onCall={() => { setWelcome(false); setPanel({ kind: "secretary", mode: "call" }); }}
          onClose={() => setWelcome(false)}
        />
      )}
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
            else if (WEB && !enteredRooms.current) { pushMember(); pushFunds(); enterRooms(); }
            else { pushMember(); pushFunds(); pushRooms(); }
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

const kindTitle = (kinds: KindCard[], id: string) => kinds.find((k) => k.id === id)?.title ?? id;
