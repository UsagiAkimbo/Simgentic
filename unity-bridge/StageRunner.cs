using System;
using System.Collections.Generic;
using TMPro;
using UnityEngine;

/// <summary>
/// Makes the agent pipeline visible: each work-order stage sends the agent's Sim to a station,
/// plays a fitting animation and shows a label over its head.
///
///   stage    station           act            label
///   brief    desk              Thinking       "Reading the brief"
///   restate  desk              Talking        "Did I get this right?" (needs you)
///   premise  whiteboard        Thinking       "Checking the premise"   ("Problem!" when fatal)
///   build    workbench         Weight Shift   "Working"
///   verify   review table      Looking Around "Under review" → "Passed ✓" / "Failed ✗"
///   approve  approval counter  Talking        "Needs your approval"
///   done     outbox → desk     Idle           "Done"
///
/// The host sends every stage event (BridgeReceiver.SetAgentStage, from components/WorkOrderPanel).
/// Agent ids: kind:&lt;agent kind&gt; (Rooms), seat:&lt;floor&gt;:&lt;slot&gt; (Agency floors),
/// site:&lt;site id&gt; (the job site's foreman). A district that knows its layout implements
/// IStationProvider; otherwise stations sit around the Sim's home spot.
/// </summary>
public class StageRunner : MonoBehaviour
{
    public interface IStationProvider
    {
        /// <summary>World position of the station for this stage, if this provider owns the Sim.</summary>
        bool TryStation(SimAgent sim, string stage, out Vector3 point);
    }

    [Serializable]
    public class StageMsg
    {
        public string agentId, stage, status, note, waitingFor;
        public bool pass = true, quiet;
    }

    static readonly Color Working = new Color(0.35f, 0.75f, 1f);
    static readonly Color NeedsYou = new Color(1f, 0.78f, 0.25f);
    static readonly Color Good = new Color(0.35f, 0.85f, 0.45f);
    static readonly Color Bad = new Color(0.95f, 0.40f, 0.35f);

    SimAgent sim;
    TextMeshPro label;
    Vector3 home;
    Quaternion homeRot;
    bool hadIdles;
    string stage = "";
    bool waiting;
    float doneTimer = -1f;

    public static bool IsBusy(SimAgent s)
    {
        var r = s != null ? s.GetComponent<StageRunner>() : null;
        return r != null && r.enabled && r.stage != "";
    }

    // ---- Routing from the host ----------------------------------------------------------------

    public static void Apply(string json)
    {
        StageMsg m;
        try { m = JsonUtility.FromJson<StageMsg>(json); } catch (Exception e) { Debug.LogWarning($"[Stage] bad message: {e.Message}"); return; }
        if (m == null || string.IsNullOrEmpty(m.agentId)) return;

        // Tell the player when an agent needs them or finishes, wherever they are in the city.
        var hud = SimsHud.Instance;
        if (hud != null && !m.quiet)
        {
            if (m.status == "waiting") hud.Notify("Work order needs you", m.note, NeedsYou);
            else if (m.stage == "done" && m.status == "done") hud.Notify("Work order done", m.note, Good);
            else if (m.status == "failed") hud.Notify("Work order stopped", m.note, Bad);
        }

        var target = Find(m.agentId);
        if (target == null) return; // the agent isn't in this scene; the panel still shows progress
        var runner = target.GetComponent<StageRunner>() ?? target.gameObject.AddComponent<StageRunner>();
        runner.Show(m);
    }

    public static SimAgent Find(string agentId)
    {
        var parts = agentId.Split(':');
        foreach (var s in SimAgent.All)
        {
            var p = s.Profile;
            if (p == null) continue;
            switch (parts[0])
            {
                case "kind": if (parts.Length > 1 && p.agentKind == parts[1] && p.id.StartsWith("room:")) return s; break;
                case "seat": if (parts.Length > 2 && s.kind == SimAgent.Kind.Agent && p.id == $"{parts[1]}:{parts[2]}") return s; break;
                case "site": if (parts.Length > 1 && p.id == "foreman:" + parts[1]) return s; break;
            }
        }
        return null;
    }

    /// <summary>The agent id the host uses for this Sim, or null if it can't take work orders.</summary>
    public static string AgentIdOf(SimProfile p)
    {
        if (p == null) return null;
        if (p.id.StartsWith("room:") && !string.IsNullOrEmpty(p.agentKind)) return "kind:" + p.agentKind;
        if (p.id.StartsWith("foreman:")) return "site:" + p.id.Substring("foreman:".Length);
        if (p.id.StartsWith("crew:") || p.id.StartsWith("site:") || p.id.StartsWith("crane:")) return null;
        if (!string.IsNullOrEmpty(p.slot) && p.id.Contains(":")) return "seat:" + p.id;
        return null;
    }

    // ---- One agent ----------------------------------------------------------------------------

    void Awake()
    {
        sim = GetComponent<SimAgent>();
        home = transform.position;
        homeRot = transform.rotation;
        hadIdles = sim.cycleIdles;

        var go = new GameObject("StageTag") { hideFlags = HideFlags.DontSave };
        go.transform.SetParent(transform, false);
        go.transform.localPosition = Vector3.up * (Mathf.Max(sim.HeadTop, 1.8f) + 0.9f) / Mathf.Max(0.01f, transform.lossyScale.y);
        label = go.AddComponent<TextMeshPro>();
        label.alignment = TextAlignmentOptions.Center;
        label.fontSize = 3.2f;
        label.fontStyle = FontStyles.Bold;
        label.outlineWidth = 0.25f;
        label.outlineColor = new Color32(10, 14, 24, 255);
        label.rectTransform.sizeDelta = new Vector2(8f, 1.5f);
        label.textWrappingMode = TextWrappingModes.NoWrap;
        TagBackdrop.Attach(label);
        go.SetActive(false);
    }

    void Show(StageMsg m)
    {
        bool newStage = m.stage != stage;
        stage = m.stage;
        waiting = m.status == "waiting";
        doneTimer = -1f;
        sim.cycleIdles = false;

        string text; Color color; string act;
        switch (m.stage)
        {
            case "brief": text = "Reading the brief"; color = Working; act = "Thinking"; break;
            case "restate": text = waiting ? "Did I get this right?" : "Restating"; color = waiting ? NeedsYou : Working; act = "Talking"; break;
            case "premise":
                text = waiting ? "Problem with the brief!" : "Checking the premise"; color = waiting ? Bad : Working; act = "Thinking"; break;
            case "build": text = "Working"; color = Working; act = "Weight Shift"; break;
            case "verify":
                bool graded = m.note != null && (m.note.StartsWith("Passed") || m.note.StartsWith("Failed"));
                text = !graded ? "Under review" : m.pass ? "Passed review" : waiting ? "Failed review" : "Failed review: reworking";
                color = !graded ? Working : m.pass ? Good : Bad; act = "Looking Around"; break;
            case "approve": text = waiting ? "Needs your approval" : "Approval"; color = waiting ? NeedsYou : Working; act = "Talking"; break;
            case "done": text = "Done"; color = Good; act = "Idle"; break;
            case "meeting": text = "In the meeting"; color = Working; act = "Thinking"; break;
            default: text = m.stage; color = Working; act = "Idle"; break;
        }
        if (m.status == "failed") { text = "Stopped"; color = Bad; }
        if (m.status == "cancelled" || m.status == "rejected") { text = m.status == "cancelled" ? "Cancelled" : "Rejected"; color = Bad; }
        label.text = text;
        label.color = color;
        label.gameObject.SetActive(true);

        if (!newStage && sim.Walking) return;
        var where = Station(m.stage);
        bool finished = m.stage == "done" || m.status == "cancelled" || m.status == "rejected" || m.status == "failed";
        sim.WalkPath(new[] { where }, () =>
        {
            sim.Play(act);
            FaceCameraIfAsking();
            if (finished) doneTimer = 4f;
        });
    }

    // ---- Agent life activities (AgentLife) ------------------------------------------------------

    static readonly Color Life = new Color(0.62f, 0.55f, 0.95f);

    public static void ApplyActivity(AgentLife.ActivityMsg m)
    {
        var target = Find(m.agentId);
        if (target == null) return;
        var runner = target.GetComponent<StageRunner>() ?? target.gameObject.AddComponent<StageRunner>();
        runner.ShowActivity(m);
    }

    void ShowActivity(AgentLife.ActivityMsg m)
    {
        // Work comes first: an agent busy with a work order doesn't wander off.
        if (stage != "" && !stage.StartsWith("life:")) return;
        if (m.phase == "done")
        {
            label.text = m.activity == "sleep" ? "Rested" : m.activity == "play" ? "Practice done" : "In step";
            label.color = Good;
            doneTimer = 3f;
            return;
        }
        stage = "life:" + m.activity;
        waiting = false;
        doneTimer = -1f;
        sim.cycleIdles = false;
        string act;
        Vector3 where;
        switch (m.activity)
        {
            case "sleep": label.text = "Zzz… sorting memories"; act = "Idle"; where = Station("sleep"); break;
            case "play": label.text = "Practising"; act = "Thinking"; where = Station("play"); break;
            default:
                label.text = "Team huddle"; act = "Talking";
                var partner = string.IsNullOrEmpty(m.partner) ? null : Find(m.partner);
                // Meet halfway between the two of them, a step apart.
                where = partner != null ? Vector3.Lerp(transform.position, partner.transform.position, 0.5f) + (transform.position - partner.transform.position).normalized * 0.7f : Station("huddle");
                break;
        }
        label.color = Life;
        label.gameObject.SetActive(true);
        sim.WalkPath(new[] { where }, () =>
        {
            sim.Play(act);
            if (m.activity == "huddle" && !string.IsNullOrEmpty(m.partner)) { var p = Find(m.partner); if (p != null) sim.Face(p.transform.position); }
        });
    }

    void FaceCameraIfAsking()
    {
        if (!waiting || Camera.main == null) return;
        sim.Face(Camera.main.transform.position);
    }

    Vector3 Station(string s)
    {
        foreach (var mb in FindObjectsByType<MonoBehaviour>(FindObjectsInactive.Exclude))
            if (mb is IStationProvider p && p.TryStation(sim, s, out var point)) return point;
        // Around the agent's home spot, a couple of metres out.
        Vector3 o;
        switch (s)
        {
            case "premise": o = new Vector3(1.8f, 0f, 0.8f); break;
            case "build": o = new Vector3(-1.6f, 0f, 1.0f); break;
            case "verify": o = new Vector3(0f, 0f, 2.0f); break;
            case "approve": o = new Vector3(1.4f, 0f, -1.4f); break;
            case "done": o = new Vector3(-1.4f, 0f, -1.2f); break;
            case "sleep": o = new Vector3(-1.8f, 0f, -1.8f); break;
            case "play": o = new Vector3(1.8f, 0f, 0.8f); break;
            case "meeting":
            case "huddle": o = new Vector3(0f, 0f, 2.0f); break;
            default: o = Vector3.zero; break;
        }
        return home + homeRot * o;
    }

    void Update()
    {
        if (label != null && label.gameObject.activeSelf && Camera.main != null)
        {
            var cam = Camera.main.transform;
            label.transform.rotation = Quaternion.LookRotation(label.transform.position - cam.position, cam.up);
            float pulse = waiting ? 1f + 0.12f * Mathf.Sin(Time.unscaledTime * 5f) : 1f;
            float dist = Vector3.Distance(cam.position, label.transform.position);
            label.transform.localScale = Vector3.one * Mathf.Clamp(dist / 21f, 0.5f, 4f) * pulse / Mathf.Max(0.01f, transform.lossyScale.y);
        }

        if (doneTimer > 0f)
        {
            doneTimer -= Time.deltaTime * Mathf.Max(0.5f, SimAgent.WorldSpeed);
            if (doneTimer <= 0f)
            {
                // Back to the desk and the usual routine.
                stage = "";
                label.gameObject.SetActive(false);
                sim.WalkPath(new[] { home }, () => { transform.rotation = homeRot; sim.cycleIdles = hadIdles; sim.Play("Idle"); });
            }
        }
    }
}
