# Sprint F — In-world Agent Monitor dashboard

Adds a Unity uGUI dashboard, rendered **inside the sprite world**, that monitors
agents: live/active agent rows with state dots, build & system health, sprint
progress bars, KPI stat tiles, and a 14-day sessions mini bar chart.

Data is **mock for now** (`lib/dashboardData.ts`) with clearly-marked
`TODO(real-data)` hooks. The live session's state is already folded in, so the
panel reacts to the current run even before the rest is wired to a real source.

## What changed in this repo (code complete, NOT yet committed or rebuilt)

- `unity-bridge/DashboardController.cs` — **new.** Runtime UI controller. Scene
  stays pure layout; children found by name at `Awake`; variable-length lists
  built by cloning one template row each. `ApplyData(json-parsed)` +
  `SetVisible(bool)`.
- `unity-bridge/BridgeReceiver.cs` — added `SetDashboardData(string json)` and
  `SetDashboardVisible(string)`, plus an auto-found `dashboardController` field
  (`FindObjectOfType<DashboardController>(true)` — includes inactive, since the
  panel starts hidden). Mirrors the existing `SetUiState` / `overlayController`
  pattern exactly.
- `lib/dashboardData.ts` — **new.** Typed payload + `getDashboardData(inputs)`.
  Field names match `DashboardController.DashboardData` (JsonUtility matches by
  name — keep them in sync).
- `app/page.tsx` — `sendDashboard` / `sendDashboardVisible` helpers; seeds data
  on Unity ready; refreshes while open during a run; the **EnviromentPanel
  "Progress" icon** (`env.progress`, previously a "Coming soon" stub) now
  toggles the dashboard.
- `unity-bridge/SpriteAgentBridge.jslib` — **unchanged.** Dashboard is JS→Unity
  only (read-only display), so no new jslib export.

## Data flow

```
page.tsx  getDashboardData(inputs)
   → unity.sendMessage("BridgeReceiver", "SetDashboardData", json)
   → BridgeReceiver.SetDashboardData(json)
   → DashboardController.ApplyData(parsed)

Open/close:  env.progress event  → SetDashboardVisible("on"|"off")
```

## Editor setup (one-time)

> Phase 0 automated this: run **Tools ▸ Simgentic ▸ Build Dashboard Panel** (see docs/PHASE_0.md).
> The manual steps below are kept as the reference for what that script builds. — required before this shows anything

Build this hierarchy under the existing `OverlayCanvas` (or any Canvas). **Names
must match exactly** — the controller finds everything by name. Every named
child is optional (missing ones are logged once and skipped), so you can stand
it up incrementally.

```
DashboardPanel              ← attach DashboardController.cs here. May start inactive.
  Title                     (TMP_Text, optional)
  Stats
    Stat_ActiveAgents       (a TMP_Text child named "Value")
    Stat_Sessions           (   "Value"   )
    Stat_Response           (   "Value"   )
    Stat_Error              (   "Value"   )
  AgentList                 (add a VerticalLayoutGroup for auto-stacking)
    AgentRowTemplate        (ONE row; kept hidden, cloned per agent)
      Dot                   (Image — colored per state)
      Name  Category  State  Meta   (TMP_Text each)
  HealthList                (VerticalLayoutGroup)
    HealthRowTemplate
      Label  Sub  Status    (TMP_Text each; Status is colored ok/warn/bad)
  SprintList                (VerticalLayoutGroup)
    SprintRowTemplate
      Name  Tag  Desc  Pct  (TMP_Text each)
      BarFill               (Image — width/fill scales to pct, colored by tag)
  SessionsChart             (empty RectTransform; bars generated at runtime)
```

Steps:
1. Copy **all** of `unity-bridge/*.cs` into the Unity project's
   `Assets/Scripts/` (full copy — a partial copy has silently regressed fixes
   before). `SpriteAgentBridge.jslib` stays at `Assets/Plugins/WebGL/`.
2. Build the hierarchy above and attach `DashboardController` to `DashboardPanel`.
3. Add `VerticalLayoutGroup` (+ optional `ContentSizeFitter`) to the three list
   containers so cloned rows stack automatically.
4. For `BarFill`, set the Image to **Filled / Horizontal / origin Left** (the
   script also drives the anchor as a fallback, so a plain stretched Image works
   too).
5. Leave `DashboardPanel` inactive in the scene if you want it hidden on boot —
   `SetDashboardVisible("on")` reveals it; `BridgeReceiver` auto-finds it even
   while inactive.
6. **Rebuild the WebGL bundle** to `public/unity/Build` as `sprite-agent.*`.
   Until then `SetDashboardData` / `SetDashboardVisible` no-op on the shipped
   bundle (same as the pending CameraController/Sprint-E calls).

Open it in-app via the radial **Desk** spoke → **Progress** icon.

## Chart caveat

Native uGUI has no line/doughnut chart primitive, so metrics render as **KPI
stat tiles + horizontal progress bars + a code-generated vertical bar chart**
(sessions/14d). That covers the dashboard intent without a plugin. If you later
want true line/area/pie charts in-world, add a charting package (e.g. XCharts)
or render them with UI Toolkit's Vector API — out of scope here.

## Wiring real data later

In `lib/dashboardData.ts`, replace the `MOCK_*` constants and the
`TODO(real-data)` bodies inside `getDashboardData`. The Unity side and the
bridge need no changes — same JSON shape, same push call.
