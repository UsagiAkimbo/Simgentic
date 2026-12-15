using System;
using System.Runtime.InteropServices;
using UnityEngine;

/// <summary>
/// Minimal bridge between the Next.js host and Unity WebGL.
///
/// Setup (one-time):
///   1. Create an empty GameObject in your scene, rename it EXACTLY to "BridgeReceiver".
///   2. Attach this script to it.
///   3. For Sprint A verification, also create a Cube in the scene named "TestCube".
///      SetAgentState will tint it a different color per state so you can see the
///      bridge working before any character/animation work.
///
/// The host calls this from JavaScript via:
///   unityInstance.SendMessage("BridgeReceiver", "SetAgentState",
///     JSON.stringify({ state: "thinking", detail: "" }));
///
/// Unity signals it's alive via JS_OnUnityReady (declared in SpriteAgentBridge.jslib).
/// </summary>
public class BridgeReceiver : MonoBehaviour
{
#if UNITY_WEBGL && !UNITY_EDITOR
    [DllImport("__Internal")]
    private static extern void JS_OnUnityReady();
#endif

    [Serializable]
    public class AgentStateMessage
    {
        public string state;
        public string detail;
    }

    public enum AgentState
    {
        Idle,
        Thinking,
        Searching,
        Reading,
        Answering,
        Done,
        Error,
        Unknown,
    }

    [Header("Optional Sprint A proof-of-bridge target")]
    [Tooltip("If present in the scene, its color will change per state.")]
    public Renderer testCubeRenderer;

    [Header("Sprint D Phase 6: dual camera mode")]
    [Tooltip("Wire the scene's CameraController here. SetCameraMode() forwards to it. Optional — auto-found at Awake if unset.")]
    [SerializeField] CameraController cameraController;

    [Header("Sprint E: Cowork overlay UI")]
    [Tooltip("Wire the OverlayCanvas's UIOverlayController here. SetUiState() forwards to it. Optional — auto-found at Awake if unset.")]
    [SerializeField] UIOverlayController overlayController;

    [Header("Sprint F: Agent Monitor dashboard")]
    [Tooltip("Wire the DashboardPanel's DashboardController here. SetDashboardData()/SetDashboardVisible() forward to it. Optional — auto-found at Awake if unset (searches inactive objects too).")]
    [SerializeField] DashboardController dashboardController;

    public AgentState CurrentState { get; private set; } = AgentState.Idle;
    public string CurrentDetail { get; private set; } = string.Empty;

    /// <summary>Fires every time SetAgentState is called from JS.</summary>
    public event Action<AgentState, string> OnStateChanged;

    void Awake()
    {
        // Name must match what JS SendMessage targets.
        gameObject.name = "BridgeReceiver";

        if (testCubeRenderer == null)
        {
            var cube = GameObject.Find("TestCube");
            if (cube != null) testCubeRenderer = cube.GetComponent<Renderer>();
        }

        if (cameraController == null)
        {
            cameraController = FindAnyObjectByType<CameraController>();
        }

        if (overlayController == null)
        {
            overlayController = FindAnyObjectByType<UIOverlayController>();
        }

        if (dashboardController == null)
        {
            // includeInactive: the DashboardPanel typically starts hidden.
            dashboardController = FindAnyObjectByType<DashboardController>(FindObjectsInactive.Include);
        }
    }

    void Start()
    {
#if UNITY_WEBGL && !UNITY_EDITOR
        // Don't steal keyboard input or focus from other DOM elements (e.g.
        // the <input> field in app/agent/page.tsx). Without this, Unity's
        // default WebGL input behavior pulls focus back to the canvas every
        // time a form field gains it, making nearby HTML inputs un-typeable.
        WebGLInput.captureAllKeyboardInput = false;

        try { JS_OnUnityReady(); }
        catch (Exception e) { Debug.LogWarning($"[Bridge] JS_OnUnityReady failed: {e.Message}"); }
#else
        Debug.Log("[Bridge] Editor play — JS bridge is a no-op here. Test with a WebGL build.");
#endif
    }

    /// <summary>
    /// Called from the host. Arg is a JSON string of AgentStateMessage shape.
    /// </summary>
    public void SetAgentState(string json)
    {
        AgentStateMessage msg;
        try
        {
            msg = JsonUtility.FromJson<AgentStateMessage>(json);
        }
        catch (Exception e)
        {
            Debug.LogError($"[Bridge] Invalid JSON: {e.Message} raw={json}");
            return;
        }

        if (msg == null || string.IsNullOrEmpty(msg.state))
        {
            Debug.LogError($"[Bridge] Empty state in message: {json}");
            return;
        }

        var parsed = ParseState(msg.state);
        CurrentState = parsed;
        CurrentDetail = msg.detail ?? string.Empty;

        Debug.Log($"[Bridge] state={parsed} detail=\"{CurrentDetail}\"");

        // Proof-of-bridge visual for Sprint A. Remove once you have a real character.
        if (testCubeRenderer != null)
        {
            var color = ColorForState(parsed);
            var mat = testCubeRenderer.material; // instances the material on first access

            // URP shaders (Lit/Unlit) expose color as "_BaseColor".
            // Built-in / Standard shaders expose it as "_Color".
            // Set whichever the current shader actually has — the other call is a no-op.
            bool wrote = false;
            if (mat.HasProperty("_BaseColor"))
            {
                mat.SetColor("_BaseColor", color);
                wrote = true;
            }
            if (mat.HasProperty("_Color"))
            {
                mat.SetColor("_Color", color);
                wrote = true;
            }
            if (!wrote)
            {
                Debug.LogWarning(
                    $"[Bridge] Material '{mat.name}' has neither _BaseColor nor _Color. " +
                    "Switch the cube's shader to URP/Unlit or Standard.");
            }
        }

        OnStateChanged?.Invoke(parsed, CurrentDetail);
    }

    /// <summary>
    /// Called from the host. Arg is a plain string: "default" or "focused".
    /// Anything unrecognized falls back to default (Sims overview) so a typo
    /// can't strand the camera in some unintended position.
    /// </summary>
    public void SetCameraMode(string mode)
    {
        if (cameraController == null)
        {
            Debug.LogWarning("[Bridge] SetCameraMode called but no CameraController is wired.");
            return;
        }

        var camMode = mode == "focused"
            ? CameraController.CameraMode.Focused
            : CameraController.CameraMode.Default;
        cameraController.SetMode(camMode);
        Debug.Log($"[Bridge] cameraMode={camMode}");
    }

    /// <summary>
    /// Called from the host. Arg is a JSON string of UIOverlayController.UiStateMessage
    /// shape: {"model":"claude-sonnet-4-5","thinking":"on"}. Pushes authoritative
    /// UI state (selected model highlight, thinking toggle) into the overlay
    /// without echoing events back to JS.
    /// </summary>
    public void SetUiState(string json)
    {
        if (overlayController == null)
        {
            Debug.LogWarning("[Bridge] SetUiState called but no UIOverlayController is wired.");
            return;
        }

        UIOverlayController.UiStateMessage msg;
        try
        {
            msg = JsonUtility.FromJson<UIOverlayController.UiStateMessage>(json);
        }
        catch (Exception e)
        {
            Debug.LogError($"[Bridge] SetUiState invalid JSON: {e.Message} raw={json}");
            return;
        }

        overlayController.ApplyUiState(msg);
        Debug.Log($"[Bridge] uiState model={msg?.model} thinking={msg?.thinking}");
    }

    /// <summary>
    /// Called from the host. Arg is a JSON string of
    /// DashboardController.DashboardData shape — agent rows, health, sprints,
    /// stat tiles, and a session series. Re-render is idempotent, so the host
    /// can push fresh data on any interval (mock now, real later).
    /// </summary>
    public void SetDashboardData(string json)
    {
        if (dashboardController == null)
        {
            Debug.LogWarning("[Bridge] SetDashboardData called but no DashboardController is wired.");
            return;
        }

        DashboardController.DashboardData data;
        try
        {
            data = JsonUtility.FromJson<DashboardController.DashboardData>(json);
        }
        catch (Exception e)
        {
            Debug.LogError($"[Bridge] SetDashboardData invalid JSON: {e.Message} raw={json}");
            return;
        }

        dashboardController.ApplyData(data);
        Debug.Log($"[Bridge] dashboard data applied (agents={data?.agents?.Length ?? 0})");
    }

    /// <summary>
    /// Called from the host. Arg is a plain string: "on" shows the dashboard,
    /// anything else hides it.
    /// </summary>
    public void SetDashboardVisible(string mode)
    {
        if (dashboardController == null)
        {
            Debug.LogWarning("[Bridge] SetDashboardVisible called but no DashboardController is wired.");
            return;
        }

        dashboardController.SetVisible(mode == "on");
        Debug.Log($"[Bridge] dashboardVisible={mode == "on"}");
    }

    // ---- Stage 1: Simgentic HQ ---------------------------------------------------------------

    /// <summary>
    /// The last city manifest from the host. Kept across scene loads, so a TowerFloors that wakes
    /// up after the message (for example right after LoadScene) still receives it.
    /// </summary>
    public static string PendingCityManifest { get; private set; }

    /// <summary>
    /// Called from the host with the city manifest JSON (scripts/import-claude-export.mjs).
    /// </summary>
    public void SetCityManifest(string json)
    {
        PendingCityManifest = json;
        var tower = FindAnyObjectByType<TowerFloors>();
        if (tower != null) tower.ApplyManifestJson(json);
        Debug.Log($"[Bridge] city manifest received ({json?.Length ?? 0} chars){(tower == null ? ", held until the tower loads" : "")}");
    }

    // ---- Sims HUD (Simgentic_HQ) -------------------------------------------------------------

    /// <summary>Host → Unity: the household's autonomy, "pause" | "play" | "fast" (saved by the host).</summary>
    public void SetAutonomy(string level)
    {
        var hud = SimsHud.Instance;
        if (hud != null) hud.SetAutonomy(level, false);
        else SimAgent.SetSpeed(SimAgent.ParseSpeed(level));
    }

    /// <summary>Host → Unity: the signed-in household member, {"id": "dad", "name": "Dad"}.</summary>
    public void SetMember(string json) => Household.SetMemberJson(json);

    /// <summary>Host → Unity: one work-order stage event (components/WorkOrderPanel → StageRunner).</summary>
    public void SetAgentStage(string json) => StageRunner.Apply(json);

    /// <summary>Host → Unity: "web" (the website: single agents only, no way into the city) or "desktop".</summary>
    public void SetEdition(string edition) => SimsHud.SetEdition(edition);

    /// <summary>Host → Unity: objects placed in agents' rooms, {"items":[{"object":"telephone","agent":"secretary"}]}.</summary>
    public void SetDeployed(string json) => Household.SetPlacedJson(json);

    /// <summary>Host → Unity: the member's rooms (kit save + occupants), app/api/rooms.</summary>
    public void SetRooms(string json) => Household.SetRoomsJson(json);

    /// <summary>Host → Unity: agent life needs ({ agents: [...] }), lib/growth.</summary>
    public void SetAgentNeeds(string json) => AgentLife.SetNeedsJson(json);

    /// <summary>Host → Unity: an agent starts or finishes sleep, practice or a huddle.</summary>
    public void SetAgentActivity(string json) => AgentLife.ApplyActivityJson(json);

    /// <summary>Host → Unity: open (or reload) the Rooms district, e.g. after hiring an agent.</summary>
    public void OpenRooms(string _) => SimsHud.OpenRoomsScene();

    [Serializable] class FundsMsg { public float spentUsd = -1f; public float budgetUsd = 50f; public bool linked; public float creditsLeftUsd = -1f; }

    /// <summary>Host → Unity: live funds, {"spentUsd": 3.2, "budgetUsd": 50, "linked": true, "creditsLeftUsd": 21.4}
    /// (creditsLeftUsd -1 = not set). Spend is Simgentic's own ledger, lib/usage.ts.</summary>
    public void SetFunds(string json)
    {
        try
        {
            var f = JsonUtility.FromJson<FundsMsg>(json);
            SimsHud.Instance?.SetFunds(f.spentUsd, f.budgetUsd, f.linked, f.creditsLeftUsd);
        }
        catch (Exception e) { Debug.LogWarning($"[Bridge] SetFunds: {e.Message}"); }
    }

    [Serializable] class NoteMsg { public string title; public string body; public string color; }

    /// <summary>Host → Unity: a Sims-style notification, {"title": "...", "body": "...", "color": "#3BD16F"}.</summary>
    public void Notify(string json)
    {
        try
        {
            var n = JsonUtility.FromJson<NoteMsg>(json);
            SimsHud.Instance?.Notify(n.title, n.body, SimProfile.ParseColor(n.color, new Color(0.27f, 0.78f, 0.98f)));
        }
        catch (Exception e) { Debug.LogWarning($"[Bridge] Notify: {e.Message}"); }
    }

    /// <summary>Called from the host to switch scenes, e.g. "Simgentic_HQ".</summary>
    public void LoadScene(string sceneName)
    {
        if (!Application.CanStreamedLevelBeLoaded(sceneName))
        {
            Debug.LogWarning($"[Bridge] LoadScene: '{sceneName}' is not in the build.");
            return;
        }
        UnityEngine.SceneManagement.SceneManager.LoadScene(sceneName);
    }

    static AgentState ParseState(string s)
    {
        switch (s)
        {
            case "idle": return AgentState.Idle;
            case "thinking": return AgentState.Thinking;
            case "searching": return AgentState.Searching;
            case "reading": return AgentState.Reading;
            case "answering": return AgentState.Answering;
            case "done": return AgentState.Done;
            case "error": return AgentState.Error;
            default: return AgentState.Unknown;
        }
    }

    static Color ColorForState(AgentState s)
    {
        switch (s)
        {
            case AgentState.Idle: return new Color(0.55f, 0.55f, 0.6f);
            case AgentState.Thinking: return new Color(0.30f, 0.60f, 1.00f);
            case AgentState.Searching: return new Color(1.00f, 0.80f, 0.20f);
            case AgentState.Reading: return new Color(0.70f, 0.40f, 1.00f);
            case AgentState.Answering: return new Color(0.20f, 0.90f, 0.40f);
            case AgentState.Done: return new Color(0.40f, 1.00f, 0.40f);
            case AgentState.Error: return new Color(1.00f, 0.30f, 0.30f);
            default: return Color.white;
        }
    }
}
