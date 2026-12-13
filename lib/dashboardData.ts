// Sprint F — data source for the in-world Agent Monitor dashboard.
//
// This shape is serialized to JSON and pushed into Unity via
//   unity.sendMessage("BridgeReceiver", "SetDashboardData", JSON.stringify(...))
// and consumed by DashboardController.DashboardData in
// unity-bridge/DashboardController.cs. Keep the field names in sync with that
// C# class (JsonUtility matches by name).
//
// RIGHT NOW everything is MOCK. The hooks below are deliberately isolated so
// wiring real data later is a small, localized change — see the TODO markers.

export type AgentState =
  | "idle"
  | "thinking"
  | "searching"
  | "reading"
  | "answering"
  | "done"
  | "error";

export type DashboardAgentRow = {
  name: string;
  category: string;
  state: AgentState;
  meta: string;
};

export type DashboardHealthRow = {
  label: string;
  sub: string;
  status: "ok" | "warn" | "bad";
  text: string;
};

export type DashboardSprintRow = {
  name: string;
  tag: "done" | "active" | "pending";
  pct: number;
  desc: string;
};

export type DashboardData = {
  title: string;
  activeAgents: string;
  sessionsToday: string;
  avgResponse: string;
  errorRate: string;
  agents: DashboardAgentRow[];
  health: DashboardHealthRow[];
  sprints: DashboardSprintRow[];
  sessions14d: number[];
};

/**
 * Live signals the host already has on hand and can fold into the dashboard
 * without inventing a backend. Pass whatever you have; everything is optional.
 *
 * TODO(real-data): widen this as you wire real sources — e.g. a metrics
 * endpoint, the SSE event log, or a per-agent registry.
 */
export type DashboardInputs = {
  /** The active agent's current state from the SSE stream (frameToUnityState). */
  currentState?: AgentState;
  /** Detail string that rode along with the current state (e.g. search query). */
  currentDetail?: string;
  /** Selected model id (page.tsx `model`). */
  model?: string;
  /** Whether extended thinking is on (page.tsx `thinking`). */
  thinking?: boolean;
  /** Number of turns in the current conversation. */
  turns?: number;
};

// ---------------------------------------------------------------------------
// MOCK DATA — replace the bodies below with real lookups when ready.
// ---------------------------------------------------------------------------

const MOCK_AGENTS: DashboardAgentRow[] = [
  { name: "Teacher's Asst.", category: "Professional", state: "answering", meta: "turn 4 · 12s" },
  { name: "Reception", category: "Professional", state: "searching", meta: "web_search" },
  { name: "Personal Shopper", category: "Personal", state: "thinking", meta: "extended" },
  { name: "Home Healthcare", category: "Social", state: "idle", meta: "waiting" },
  { name: "Payroll", category: "Industrial", state: "error", meta: "rate limit" },
];

const MOCK_HEALTH: DashboardHealthRow[] = [
  { label: "WebGL bundle (sprite-agent)", sub: "public/unity/Build · built 2026-05-13", status: "warn", text: "Stale" },
  { label: "Agent SSE stream", sub: "app/api/agent/route.ts", status: "ok", text: "Healthy" },
  { label: "Unity bridge sync", sub: "BridgeReceiver.SendMessage", status: "ok", text: "Connected" },
  { label: "Camera controller", sub: "predates bundle — calls no-op", status: "warn", text: "Rebuild needed" },
  { label: "Vercel deploy", sub: "production", status: "ok", text: "Live" },
];

const MOCK_SPRINTS: DashboardSprintRow[] = [
  { name: "Sprint A — Bridge", tag: "done", pct: 100, desc: "JS↔Unity bridge plumbing." },
  { name: "Sprint B — Character / room", tag: "done", pct: 100, desc: "Sprite character + room scene." },
  { name: "Sprint C — Stream wiring", tag: "done", pct: 100, desc: "SSE state drives the character." },
  { name: "Sprint D — Idle / multi-turn", tag: "done", pct: 100, desc: "Idle behaviors, history, + button." },
  { name: "Sprint E — Cowork UI overlay", tag: "done", pct: 100, desc: "Radial menu + panels + model picker." },
  { name: "Sprint F — Agent Monitor", tag: "active", pct: 70, desc: "In-world dashboard (this feature)." },
  { name: "Specialty agents rollout", tag: "pending", pct: 10, desc: "5 categories across the agent world." },
];

const MOCK_SESSIONS_14D = [62, 71, 58, 80, 95, 110, 73, 64, 88, 102, 121, 96, 115, 128];

/**
 * Build the dashboard payload. Today this is mostly static mock data; the
 * `inputs` argument lets the live agent state flow through immediately so the
 * panel reacts to the real session even before the rest is wired.
 */
export function getDashboardData(inputs: DashboardInputs = {}): DashboardData {
  // TODO(real-data): replace MOCK_AGENTS with a real agent registry. For now,
  // reflect the live session as the first row so the panel isn't purely fake.
  const agents = [...MOCK_AGENTS];
  if (inputs.currentState) {
    agents[0] = {
      name: "This session",
      category: "Active",
      state: inputs.currentState,
      meta: inputs.currentDetail?.slice(0, 24) || `turn ${inputs.turns ?? 0}`,
    };
  }

  return {
    title: "Agent Monitor",
    // TODO(real-data): pull these from a metrics source.
    activeAgents: String(agents.filter((a) => a.state !== "idle").length),
    sessionsToday: "128",
    avgResponse: "1.9s",
    errorRate: "0.8%",
    agents,
    health: MOCK_HEALTH,
    sprints: MOCK_SPRINTS,
    sessions14d: MOCK_SESSIONS_14D,
  };
}
