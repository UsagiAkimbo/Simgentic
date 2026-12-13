using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;
using TMPro;

/// <summary>
/// Sprint F: an in-world "Agent Monitor" dashboard rendered with Unity uGUI.
///
/// Design follows UIOverlayController: the scene is PURE LAYOUT (a panel with a
/// few named children + one template row per list), and ALL behavior lives
/// here in code so unity-bridge/ stays the single source of truth. Nothing is
/// wired by hand in the Inspector — children are found by name at Awake, and
/// variable-length lists (agents / health / sprints) are built by CLONING a
/// single template row at runtime. That means re-authoring the panel art never
/// silently drops a binding, and adding a fifth agent needs no scene edit.
///
/// Data flow (mock now, real later — both look identical to Unity):
///   JS host → unity.SendMessage("BridgeReceiver", "SetDashboardData", json)
///           → BridgeReceiver.SetDashboardData(json)
///           → DashboardController.ApplyData(parsed)
///   Visibility: BridgeReceiver.SetDashboardVisible("on"|"off") → SetVisible().
///
/// Setup (one-time, in the Editor) — see docs/SPRINT_F.md for the full walk-
/// through. Expected hierarchy (names MUST match the constants below):
///   DashboardPanel            (this script attached; starts inactive is fine)
///     Title                   (TMP_Text — optional)
///     Stats
///       Stat_ActiveAgents     (TMP_Text named "Value" somewhere under it)
///       Stat_Sessions         (   "   )
///       Stat_Response         (   "   )
///       Stat_Error            (   "   )
///     AgentList
///       AgentRowTemplate      (Image "Dot"; TMP_Texts "Name","Category","State","Meta")
///     HealthList
///       HealthRowTemplate     (TMP_Texts "Label","Sub","Status")
///     SprintList
///       SprintRowTemplate     (TMP_Texts "Name","Tag","Desc","Pct"; Image "BarFill")
///     SessionsChart           (empty container; bars are generated at runtime)
///
/// Every named child is OPTIONAL: a missing one is logged once and skipped, so
/// you can stand the panel up incrementally without the script throwing.
/// </summary>
public class DashboardController : MonoBehaviour
{
    // ---- JSON contract (JsonUtility-friendly: flat fields + arrays) ---------

    [Serializable]
    public class DashboardData
    {
        public string title;
        public string activeAgents;
        public string sessionsToday;
        public string avgResponse;
        public string errorRate;
        public AgentRow[] agents;
        public HealthRow[] health;
        public SprintRow[] sprints;
        public int[] sessions14d;
    }

    [Serializable]
    public class AgentRow
    {
        public string name;
        public string category;
        public string state;  // idle|thinking|searching|reading|answering|done|error
        public string meta;
    }

    [Serializable]
    public class HealthRow
    {
        public string label;
        public string sub;
        public string status; // ok|warn|bad
        public string text;
    }

    [Serializable]
    public class SprintRow
    {
        public string name;
        public string tag;    // done|active|pending
        public int pct;       // 0..100
        public string desc;
    }

    // ---- Scene object names (must match the hierarchy) ----------------------

    const string StatsName = "Stats";
    const string AgentListName = "AgentList";
    const string HealthListName = "HealthList";
    const string SprintListName = "SprintList";
    const string SessionsChartName = "SessionsChart";
    const string AgentRowTemplateName = "AgentRowTemplate";
    const string HealthRowTemplateName = "HealthRowTemplate";
    const string SprintRowTemplateName = "SprintRowTemplate";

    [Header("State dot colors (match BridgeReceiver state palette)")]
    [SerializeField] Color idleColor = new Color(0.61f, 0.64f, 0.69f);
    [SerializeField] Color thinkingColor = new Color(0.39f, 0.40f, 0.95f);
    [SerializeField] Color searchingColor = new Color(0.05f, 0.65f, 0.91f);
    [SerializeField] Color readingColor = new Color(0.96f, 0.62f, 0.04f);
    [SerializeField] Color answeringColor = new Color(0.13f, 0.77f, 0.37f);
    [SerializeField] Color doneColor = new Color(0.09f, 0.64f, 0.29f);
    [SerializeField] Color errorColor = new Color(0.94f, 0.27f, 0.27f);

    [Header("Health status colors")]
    [SerializeField] Color okColor = new Color(0.08f, 0.50f, 0.24f);
    [SerializeField] Color warnColor = new Color(0.71f, 0.33f, 0.04f);
    [SerializeField] Color badColor = new Color(0.73f, 0.11f, 0.11f);

    [Header("Sprint bar colors")]
    [SerializeField] Color barDone = new Color(0.13f, 0.77f, 0.37f);
    [SerializeField] Color barActive = new Color(0.39f, 0.40f, 0.95f);
    [SerializeField] Color barPending = new Color(0.80f, 0.82f, 0.86f);

    [Header("Sessions bar chart")]
    [SerializeField] Color chartBarColor = new Color(0.39f, 0.40f, 0.95f);
    [SerializeField] float chartBarGap = 4f;

    // Found at Awake.
    Transform stats;
    Transform agentList, healthList, sprintList, sessionsChart;
    GameObject agentTemplate, healthTemplate, sprintTemplate;

    // Track clones so re-applying data clears the previous render.
    readonly List<GameObject> spawned = new List<GameObject>();

    bool wired;

    void Awake()
    {
        stats = transform.Find(StatsName);
        agentList = transform.Find(AgentListName);
        healthList = transform.Find(HealthListName);
        sprintList = transform.Find(SprintListName);
        sessionsChart = transform.Find(SessionsChartName);

        agentTemplate = FindTemplate(agentList, AgentRowTemplateName);
        healthTemplate = FindTemplate(healthList, HealthRowTemplateName);
        sprintTemplate = FindTemplate(sprintList, SprintRowTemplateName);

        // Templates are layout fixtures, not live rows — hide them.
        if (agentTemplate != null) agentTemplate.SetActive(false);
        if (healthTemplate != null) healthTemplate.SetActive(false);
        if (sprintTemplate != null) sprintTemplate.SetActive(false);

        wired = true;
    }

    static GameObject FindTemplate(Transform list, string name)
    {
        if (list == null) return null;
        var t = list.Find(name);
        if (t == null)
        {
            Debug.LogWarning($"[Dashboard] Template '{name}' not found under '{list.name}'. That list won't render.");
            return null;
        }
        return t.gameObject;
    }

    // ---- JS → Unity (called via BridgeReceiver) -----------------------------

    /// <summary>Show or hide the whole dashboard panel.</summary>
    public void SetVisible(bool visible)
    {
        gameObject.SetActive(visible);
    }

    /// <summary>Render a full data payload. Safe to call repeatedly.</summary>
    public void ApplyData(DashboardData data)
    {
        if (data == null) return;
        if (!wired) Awake();

        SetStat("Stat_ActiveAgents", data.activeAgents);
        SetStat("Stat_Sessions", data.sessionsToday);
        SetStat("Stat_Response", data.avgResponse);
        SetStat("Stat_Error", data.errorRate);

        ClearSpawned();
        RenderAgents(data.agents);
        RenderHealth(data.health);
        RenderSprints(data.sprints);
        RenderSessionsChart(data.sessions14d);
    }

    // ---- Stat tiles ---------------------------------------------------------

    void SetStat(string tileName, string value)
    {
        if (stats == null || string.IsNullOrEmpty(value)) return;
        var tile = stats.Find(tileName);
        if (tile == null) return;
        // Prefer a child named "Value"; otherwise use the first TMP_Text found.
        var valueT = tile.Find("Value");
        var label = valueT != null
            ? valueT.GetComponent<TMP_Text>()
            : tile.GetComponentInChildren<TMP_Text>(true);
        if (label != null) label.text = value;
    }

    // ---- List renderers (clone template per item) ---------------------------

    void RenderAgents(AgentRow[] rows)
    {
        if (agentTemplate == null || rows == null) return;
        foreach (var r in rows)
        {
            var go = Instantiate(agentTemplate, agentList);
            go.name = "AgentRow";
            go.SetActive(true);
            spawned.Add(go);

            SetText(go.transform, "Name", r.name);
            SetText(go.transform, "Category", r.category);
            SetText(go.transform, "State", Capitalize(r.state));
            SetText(go.transform, "Meta", r.meta);

            var dotT = go.transform.Find("Dot");
            var dot = dotT != null ? dotT.GetComponent<Image>() : null;
            if (dot != null) dot.color = ColorForState(r.state);
        }
    }

    void RenderHealth(HealthRow[] rows)
    {
        if (healthTemplate == null || rows == null) return;
        foreach (var r in rows)
        {
            var go = Instantiate(healthTemplate, healthList);
            go.name = "HealthRow";
            go.SetActive(true);
            spawned.Add(go);

            SetText(go.transform, "Label", r.label);
            SetText(go.transform, "Sub", r.sub);

            var statusT = go.transform.Find("Status");
            var status = statusT != null ? statusT.GetComponent<TMP_Text>() : null;
            if (status != null)
            {
                status.text = r.text;
                status.color = ColorForHealth(r.status);
            }
        }
    }

    void RenderSprints(SprintRow[] rows)
    {
        if (sprintTemplate == null || rows == null) return;
        foreach (var r in rows)
        {
            var go = Instantiate(sprintTemplate, sprintList);
            go.name = "SprintRow";
            go.SetActive(true);
            spawned.Add(go);

            SetText(go.transform, "Name", r.name);
            SetText(go.transform, "Tag", TagLabel(r.tag));
            SetText(go.transform, "Desc", r.desc);
            SetText(go.transform, "Pct", $"{r.pct}%");

            var fillT = go.transform.Find("BarFill");
            var fill = fillT != null ? fillT.GetComponent<Image>() : null;
            if (fill != null)
            {
                fill.color = BarColor(r.tag);
                // Works whether the Image is set to Filled or stretched: set
                // both fillAmount and horizontal anchor so either rig animates.
                fill.fillAmount = Mathf.Clamp01(r.pct / 100f);
                var rt = fill.rectTransform;
                rt.anchorMin = new Vector2(0f, rt.anchorMin.y);
                rt.anchorMax = new Vector2(Mathf.Clamp01(r.pct / 100f), rt.anchorMax.y);
                rt.offsetMin = new Vector2(0f, rt.offsetMin.y);
                rt.offsetMax = new Vector2(0f, rt.offsetMax.y);
            }
        }
    }

    // ---- Mini bar chart (generated entirely in code) ------------------------

    void RenderSessionsChart(int[] series)
    {
        if (sessionsChart == null || series == null || series.Length == 0) return;

        var rect = sessionsChart as RectTransform ?? sessionsChart.GetComponent<RectTransform>();
        float width = rect != null ? rect.rect.width : 300f;
        int n = series.Length;
        float totalGap = chartBarGap * (n - 1);
        float barW = Mathf.Max(2f, (width - totalGap) / n);

        int max = 1;
        foreach (var v in series) if (v > max) max = v;

        for (int i = 0; i < n; i++)
        {
            var barGo = new GameObject($"Bar_{i}", typeof(RectTransform), typeof(Image));
            barGo.transform.SetParent(sessionsChart, false);
            spawned.Add(barGo);

            var img = barGo.GetComponent<Image>();
            img.color = chartBarColor;

            var rt = barGo.GetComponent<RectTransform>();
            // Anchored to bottom-left of the container; height scaled to value.
            rt.anchorMin = new Vector2(0f, 0f);
            rt.anchorMax = new Vector2(0f, 0f);
            rt.pivot = new Vector2(0f, 0f);
            float h = (float)series[i] / max; // 0..1 of container height
            rt.anchoredPosition = new Vector2(i * (barW + chartBarGap), 0f);
            rt.sizeDelta = new Vector2(barW, 0f);
            // Height as a fraction of parent: use anchors on Y for resilience.
            rt.anchorMax = new Vector2(0f, h);
            rt.sizeDelta = new Vector2(barW, 0f);
            rt.offsetMin = new Vector2(rt.offsetMin.x, 0f);
            rt.offsetMax = new Vector2(rt.offsetMax.x, 0f);
        }
    }

    // ---- Helpers ------------------------------------------------------------

    void ClearSpawned()
    {
        foreach (var go in spawned) if (go != null) Destroy(go);
        spawned.Clear();
    }

    static void SetText(Transform root, string childName, string value)
    {
        var t = root.Find(childName);
        if (t == null) return;
        var label = t.GetComponent<TMP_Text>();
        if (label != null) label.text = value ?? string.Empty;
    }

    static string Capitalize(string s)
    {
        if (string.IsNullOrEmpty(s)) return s;
        return char.ToUpperInvariant(s[0]) + s.Substring(1);
    }

    static string TagLabel(string tag)
    {
        switch (tag)
        {
            case "done": return "Done";
            case "active": return "In progress";
            case "pending": return "Planned";
            default: return tag ?? string.Empty;
        }
    }

    Color ColorForState(string s)
    {
        switch (s)
        {
            case "idle": return idleColor;
            case "thinking": return thinkingColor;
            case "searching": return searchingColor;
            case "reading": return readingColor;
            case "answering": return answeringColor;
            case "done": return doneColor;
            case "error": return errorColor;
            default: return idleColor;
        }
    }

    Color ColorForHealth(string s)
    {
        switch (s)
        {
            case "ok": return okColor;
            case "warn": return warnColor;
            case "bad": return badColor;
            default: return okColor;
        }
    }

    Color BarColor(string tag)
    {
        switch (tag)
        {
            case "done": return barDone;
            case "active": return barActive;
            case "pending": return barPending;
            default: return barActive;
        }
    }
}
