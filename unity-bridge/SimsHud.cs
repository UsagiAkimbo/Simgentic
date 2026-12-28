using System;
using System.Collections;
using System.Collections.Generic;
using TMPro;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.SceneManagement;

/// <summary>
/// Simgentic's Sims 4-style HUD, translated to our data. Pure layout under the HQ canvas, built by
/// the HQ builder and found here by name (same pattern as CityNavigator and UIOverlayController):
///
///   SimPanel      bottom-left: portrait, name, mood (plumbob colour + reason), tabs
///                 Needs | Traits (coworkers) or Skills (agents) | Career | Relationships
///   Household     the Sims you can switch between: the floor's Agency, or recent coworkers
///   FundsBar      top-right: household funds (API spend vs budget), speed = agent autonomy
///                 (pause / play / fast), clock, main menu
///   Notifications Sims-style notification wall under the funds bar
///   ModeBar       bottom-right: Live, Build, Buy, Map
///   PieMenu       the interaction pie that opens when you tap a Sim
///   BuyPanel      Buy mode: the catalog of skills and office objects agents can use
///   MapPanel      choose a district: HQ tower, Commerce, Construction (Claude Code, coming)
///   MenuPanel     main menu: resume, refresh city data, help, back to the classic agent
///
/// The canvas scaler adapts: portrait phones scale by width, landscape screens by height.
/// </summary>
public class SimsHud : MonoBehaviour
{
    [SerializeField] RectTransform root;
    [SerializeField] CityNavigator navigator;
    [SerializeField] TowerFloors tower;

    public static SimsHud Instance { get; private set; }

    // ---- Found by name ------------------------------------------------------------------------
    GameObject simPanel, household, fundsBar, notifications, modeBar, pieMenu, buyPanel, mapPanel, menuPanel;
    Image portrait, moodDot;
    TMP_Text portraitInitial, simName, simSubtitle, moodLabel, moodReason, fundsText, fundsNote, clock;
    RectTransform content, rowTemplate, portraitTemplate, noteTemplate, pieCenter, optionTemplate, itemTemplate;
    TMP_Text pieHead, buyDetail;
    readonly Dictionary<string, Button> tabs = new Dictionary<string, Button>();
    readonly Dictionary<string, Image> speedButtons = new Dictionary<string, Image>();
    readonly Dictionary<string, Image> modeButtons = new Dictionary<string, Image>();

    static readonly Color TabOn = new Color(0.27f, 0.78f, 0.98f);
    static readonly Color TabOff = new Color(1f, 1f, 1f, 0.10f);
    static readonly Color Good = new Color(0.36f, 0.82f, 0.44f);
    static readonly Color Okay = new Color(0.93f, 0.78f, 0.25f);
    static readonly Color Bad = new Color(0.90f, 0.33f, 0.28f);

    string tab = "needs";
    SimProfile shown;
    readonly List<GameObject> rows = new List<GameObject>();
    readonly List<GameObject> portraits = new List<GameObject>();
    readonly List<GameObject> notes = new List<GameObject>();
    readonly List<GameObject> options = new List<GameObject>();
    readonly List<GameObject> items = new List<GameObject>();
    CanvasScaler scaler;
    bool landscape;
    float clockTimer;
    bool welcomed;
    string mode = "live";

    // Household funds (manifest, then live from the host).
    float spentUsd = -1f, budgetUsd = 50f, creditsLeftUsd = -1f;
    bool linked;

    void Awake()
    {
        Instance = this;
        if (root == null) root = (RectTransform)transform;
        scaler = root.GetComponentInParent<CanvasScaler>();
        if (navigator == null) navigator = FindAnyObjectByType<CityNavigator>();
        if (tower == null) tower = FindAnyObjectByType<TowerFloors>();

        simPanel = Find("SimPanel");
        if (simPanel != null)
        {
            portrait = Img(simPanel, "Portrait");
            portraitInitial = Txt(simPanel, "Portrait/Initial");
            simName = Txt(simPanel, "Name");
            simSubtitle = Txt(simPanel, "Subtitle");
            moodDot = Img(simPanel, "Mood/Dot");
            moodLabel = Txt(simPanel, "Mood/Label");
            moodReason = Txt(simPanel, "Mood/Reason");
            content = Rect(simPanel, "Content");
            rowTemplate = Rect(simPanel, "Content/RowTemplate");
            foreach (var t in new[] { "needs", "traits", "career", "relations" })
            {
                var b = Btn(simPanel, "Tabs/Tab_" + t);
                if (b == null) continue;
                tabs[t] = b;
                string id = t;
                b.onClick.AddListener(() => { tab = id; Render(); });
            }
            Btn(simPanel, "CloseButton")?.onClick.AddListener(() => SimSelection.Clear());
            simPanel.SetActive(false);
        }

        household = Find("Household");
        portraitTemplate = household != null ? Rect(household, "PortraitTemplate") : null;

        fundsBar = Find("FundsBar");
        if (fundsBar != null)
        {
            fundsText = Txt(fundsBar, "Funds");
            fundsNote = Txt(fundsBar, "FundsNote");
            clock = Txt(fundsBar, "Clock");
            foreach (var s in new[] { "pause", "play", "fast" })
            {
                var b = Btn(fundsBar, "Speed_" + s);
                if (b == null) continue;
                speedButtons[s] = b.GetComponent<Image>();
                string id = s;
                b.onClick.AddListener(() => SetAutonomy(id, true));
            }
            Btn(fundsBar, "MenuButton")?.onClick.AddListener(() => Toggle(menuPanel));
            // Tapping the money opens Usage & credits on the host (components/UsagePanel.tsx).
            foreach (var t in new[] { fundsText, fundsNote })
            {
                if (t == null) continue;
                t.raycastTarget = true;
                var b = t.GetComponent<Button>() ?? t.gameObject.AddComponent<Button>();
                b.targetGraphic = t;
                b.onClick.AddListener(() => HostBridge.Send("usage.open", ""));
            }
        }

        notifications = Find("Notifications");
        noteTemplate = notifications != null ? Rect(notifications, "NoteTemplate") : null;

        modeBar = Find("ModeBar");
        if (modeBar != null)
            foreach (var m in new[] { "live", "build", "buy", "map" })
            {
                var b = Btn(modeBar, "Mode_" + m);
                if (b == null) continue;
                modeButtons[m] = b.GetComponent<Image>();
                string id = m;
                b.onClick.AddListener(() => SetMode(id));
            }

        pieMenu = Find("PieMenu");
        if (pieMenu != null)
        {
            pieCenter = Rect(pieMenu, "Center");
            pieHead = Txt(pieMenu, "Center/Head");
            optionTemplate = Rect(pieMenu, "Center/OptionTemplate");
            pieMenu.GetComponent<Button>()?.onClick.AddListener(ClosePie);
            pieMenu.SetActive(false);
        }

        buyPanel = Find("BuyPanel");
        if (buyPanel != null)
        {
            itemTemplate = Rect(buyPanel, "Grid/Items/ItemTemplate");
            buyDetail = Txt(buyPanel, "Detail");
            Btn(buyPanel, "CloseButton")?.onClick.AddListener(() => SetMode("live"));
            buyPanel.SetActive(false);
        }

        mapPanel = Find("MapPanel");
        if (mapPanel != null)
        {
            Btn(mapPanel, "Dist_HQ")?.onClick.AddListener(() => { SetMode("live"); if (navigator != null) navigator.GoToTower(); else LoadScene(HQScene, null); });
            Btn(mapPanel, "Dist_Commerce")?.onClick.AddListener(() => { SetMode("live"); if (navigator != null) navigator.GoToCommerce(); else LoadScene(HQScene, "commerce"); });
            Btn(mapPanel, "Hire_Agent")?.onClick.AddListener(() => { mapPanel.SetActive(false); HostBridge.Send("agent.hire", ""); });
            Btn(mapPanel, "Dist_Rooms")?.onClick.AddListener(() => { SetMode("live"); if (SceneManager.GetActiveScene().name != RoomsScene) LoadScene(RoomsScene, null); });
            Btn(mapPanel, "Dist_Construction")?.onClick.AddListener(() => { SetMode("live"); if (navigator != null) navigator.GoToConstruction(); else LoadScene(HQScene, "construction"); });
            Btn(mapPanel, "CloseButton")?.onClick.AddListener(() => SetMode("live"));
            mapPanel.SetActive(false);
        }

        menuPanel = Find("MenuPanel");
        if (menuPanel != null)
        {
            Btn(menuPanel, "Btn_Resume")?.onClick.AddListener(() => menuPanel.SetActive(false));
            Btn(menuPanel, "Btn_Refresh")?.onClick.AddListener(() =>
            {
                menuPanel.SetActive(false);
                HostBridge.Send("city.refresh");
                Notify("Refreshing the city", "Fetching the latest city data from the host.", TabOn);
            });
            Btn(menuPanel, "Btn_Help")?.onClick.AddListener(() =>
            {
                var body = Txt(menuPanel, "Body");
                if (body != null) body.gameObject.SetActive(!body.gameObject.activeSelf);
            });
            Btn(menuPanel, "Btn_Classic")?.onClick.AddListener(() => HostBridge.Send("nav.classic"));
            Btn(menuPanel, "Btn_Life")?.onClick.AddListener(() => { menuPanel.SetActive(false); HostBridge.Send("life.settings", ""); });
            var help = Txt(menuPanel, "Body");
            if (help != null) help.gameObject.SetActive(false);
            menuPanel.SetActive(false);
        }

        if (rowTemplate != null) rowTemplate.gameObject.SetActive(false);
        if (portraitTemplate != null) portraitTemplate.gameObject.SetActive(false);
        if (noteTemplate != null) noteTemplate.gameObject.SetActive(false);
        if (optionTemplate != null) optionTemplate.gameObject.SetActive(false);
        if (itemTemplate != null) itemTemplate.gameObject.SetActive(false);

        SimSelection.Changed += OnSelection;
        SimAgent.SpeedChanged += OnSpeed;
        if (tower != null) tower.ManifestApplied += OnManifest;
    }

    void Start()
    {
        if (household != null && portraits.Count == 0) household.SetActive(false);
        if (navigator == null) AdoptStandaloneScene();
        OnSpeed(SimAgent.Speed);
        HighlightMode();
        RenderFunds();
        if (tower != null && tower.Manifest != null) OnManifest(tower.Manifest);
        AdaptScaler(true);
        ApplyEdition();
    }

    // Scenes without the city (the Rooms district): the HQ-only panels go away and the lot chip
    // says where you are, with its back button returning to the city.
    void AdoptStandaloneScene()
    {
        foreach (var name in new[] { "FloorCard", "ObjectPanel" })
        {
            var t = root.Find(name);
            if (t != null) t.gameObject.SetActive(false);
        }
        var lot = root.Find("FloorHud");
        if (lot == null) return;
        lot.gameObject.SetActive(true);
        var title = lot.Find("Title")?.GetComponent<TMP_Text>();
        var meta = lot.Find("Meta")?.GetComponent<TMP_Text>();
        if (title != null) title.text = "Your rooms";
        if (meta != null) meta.text = $"{Household.MemberName} · single agents";
        var back = lot.Find("BackButton")?.GetComponent<Button>();
        if (back != null) back.onClick.AddListener(() => LoadScene(HQScene, null));
    }

    void OnDestroy()
    {
        SimSelection.Changed -= OnSelection;
        SimAgent.SpeedChanged -= OnSpeed;
        if (tower != null) tower.ManifestApplied -= OnManifest;
        if (Instance == this) Instance = null;
    }

    void Update()
    {
        AdaptScaler(false);
        if (household != null)
        {
            bool show = householdWanted && !KitListOpen();
            if (household.activeSelf != show) household.SetActive(show);
        }
        clockTimer -= Time.unscaledDeltaTime;
        if (clock != null && clockTimer <= 0f)
        {
            clockTimer = 1f;
            clock.text = DateTime.Now.ToString("ddd h:mm tt");
        }
    }

    void AdaptScaler(bool force)
    {
        if (scaler == null) return;
        bool l = Screen.width > Screen.height;
        if (!force && l == landscape) return;
        landscape = l;
        scaler.referenceResolution = l ? new Vector2(1920f, 1080f)
            : WebEdition ? new Vector2(880f, 1760f) // fewer panels than the city, so phones get bigger text
            : new Vector2(1080f, 1920f);
        scaler.matchWidthOrHeight = l ? 1f : 0f;
    }

    // ---- Manifest, household, funds ---------------------------------------------------------------

    void OnManifest(TowerFloors.CityManifest m)
    {
        var h = m?.household;
        if (h != null)
        {
            budgetUsd = h.budgetUsd > 0 ? h.budgetUsd : 50f;
            spentUsd = h.spentUsd;
            linked = h.linked;
            if (!string.IsNullOrEmpty(h.autonomy)) SimAgent.SetSpeed(SimAgent.ParseSpeed(h.autonomy));
        }
        RenderFunds();
        if (welcomed) return;
        welcomed = true;
        int coworkers = m?.commerce?.coworkers?.Length ?? 0;
        int floors = m?.tower?.floors?.Length ?? 0;
        Notify("Welcome to Simgentic", $"{floors} floors of Agencies in the tower and {coworkers} coworkers out in the Commerce district. Tap the map to look around.", Good);
        if (!linked) Notify("Funds not linked yet", "Household funds will track API spend once Claude Platform billing is linked.", Okay);
    }

    /// <summary>Live funds from the host: spend this month, the monthly budget, and credits left (-1 = not set).</summary>
    public void SetFunds(float spent, float budget, bool isLinked, float creditsLeft = -1f)
    {
        spentUsd = spent; if (budget > 0) budgetUsd = budget; linked = isLinked; creditsLeftUsd = creditsLeft;
        RenderFunds();
    }

    void RenderFunds()
    {
        if (fundsText != null)
            fundsText.text = spentUsd < 0f ? $"§ —  of ${budgetUsd:0.00}" : $"§ ${Mathf.Max(0f, budgetUsd - spentUsd):0.00} left";
        if (fundsNote != null)
            fundsNote.text = !linked ? "Billing not linked"
                : spentUsd < 0f ? "Tap for usage"
                : creditsLeftUsd >= 0f ? $"${spentUsd:0.00} spent · ~${creditsLeftUsd:0.00} credits"
                : $"${spentUsd:0.00} spent of ${budgetUsd:0.00}";
    }

    bool householdWanted;

    // Build mode: the kit's room or furniture list fills the left side, where the portraits are.
    static bool KitListOpen()
    {
        if (AgentRoomsDirector.Instance == null) return false;
        var ui = RoomBuildingStarterKit.UI.InGameUI.inst;
        return ui != null && ((ui.RoomListPanel != null && ui.RoomListPanel.activeInHierarchy)
                           || (ui.FurnitureListPanel != null && ui.FurnitureListPanel.activeInHierarchy));
    }

    public void ShowHousehold(IList<SimAgent> sims, string caption = null)
    {
        foreach (var p in portraits) if (p != null) Destroy(p);
        portraits.Clear();
        if (household == null || portraitTemplate == null) return;
        householdWanted = sims != null && sims.Count > 0;
        household.SetActive(householdWanted && !KitListOpen());
        if (sims == null) return;
        int i = 0;
        foreach (var s in sims)
        {
            if (s == null || s.Profile == null) continue;
            var go = Instantiate(portraitTemplate.gameObject, portraitTemplate.parent);
            go.SetActive(true);
            var rt = (RectTransform)go.transform;
            rt.anchoredPosition = new Vector2(i * (rt.sizeDelta.x + 12f), 0f);
            go.GetComponent<Image>().color = s.Profile.color;
            var initial = go.transform.Find("Initial")?.GetComponent<TMP_Text>();
            if (initial != null) initial.text = Initial(s.Profile.name);
            var sim = s;
            go.GetComponent<Button>()?.onClick.AddListener(() => { SimSelection.Select(sim); navigator?.FocusOn(sim); });
            portraits.Add(go);
            if (++i >= 6) break;
        }
        var cap = Txt(household, "Caption");
        if (cap != null) cap.text = caption ?? "";
    }

    // ---- Selected Sim -------------------------------------------------------------------------------

    void OnSelection(SimAgent sim)
    {
        ClosePie();
        if (sim == null || sim.Profile == null) { HideSim(); return; }
        navigator?.HidePanel();
        ShowSim(sim.Profile);
    }

    public void ShowSim(SimProfile p)
    {
        AgentLife.Decorate(p); // life needs from the host, if any
        shown = p;
        if (simPanel == null) return;
        simPanel.SetActive(true);
        if (portrait != null) portrait.color = p.color;
        if (portraitInitial != null) portraitInitial.text = Initial(p.name);
        if (simName != null) simName.text = p.name;
        if (simSubtitle != null) simSubtitle.text = p.subtitle;
        if (moodDot != null) moodDot.color = p.moodColor;
        if (moodLabel != null) moodLabel.text = p.mood;
        if (moodReason != null) moodReason.text = p.moodReason;
        var traitsLabel = tabs.TryGetValue("traits", out var tb) ? tb.GetComponentInChildren<TMP_Text>() : null;
        if (traitsLabel != null) traitsLabel.text = p.traitsTabName;
        Render();
    }

    public void HideSim()
    {
        shown = null;
        if (simPanel != null) simPanel.SetActive(false);
    }

    void Render()
    {
        foreach (var kv in tabs) kv.Value.GetComponent<Image>().color = kv.Key == tab ? TabOn : TabOff;
        foreach (var r in rows) if (r != null) Destroy(r);
        rows.Clear();
        if (shown == null || rowTemplate == null) return;

        switch (tab)
        {
            case "needs":
                foreach (var n in shown.needs) Row("", n.label, "", n.value, NeedColor(n.value));
                if (shown.needs.Length == 0) Row("", "No needs reported yet.", "", -1f, Color.clear);
                break;
            case "traits":
                foreach (var l in shown.traits) Row(l.icon, l.label, l.detail, -1f, Color.clear);
                break;
            case "career":
                foreach (var l in shown.career) Row(l.icon, l.label, l.detail, l.value > 0f ? l.value : -1f, TabOn);
                break;
            case "relations":
                foreach (var l in shown.relationships) Row(l.icon, l.label, l.detail, l.value, Good);
                break;
        }
    }

    void Row(string icon, string label, string detail, float bar, Color barColor)
    {
        var go = Instantiate(rowTemplate.gameObject, rowTemplate.parent);
        go.SetActive(true);
        var rt = (RectTransform)go.transform;
        rt.anchoredPosition = new Vector2(0f, -rows.Count * rt.sizeDelta.y);
        Set(go, "Icon", icon);
        Set(go, "Label", label);
        Set(go, "Detail", detail);
        var bg = go.transform.Find("BarBg");
        if (bg != null)
        {
            bg.gameObject.SetActive(bar >= 0f);
            var fill = bg.Find("BarFill") as RectTransform;
            if (fill != null)
            {
                fill.anchorMax = new Vector2(Mathf.Clamp01(bar), 1f);
                fill.GetComponent<Image>().color = barColor;
            }
        }
        rows.Add(go);
    }

    static Color NeedColor(float v) => v >= 0.6f ? Good : v >= 0.3f ? Okay : Bad;

    // ---- Autonomy (speed) ---------------------------------------------------------------------------

    public void SetAutonomy(string id, bool fromUser)
    {
        var a = SimAgent.ParseSpeed(id);
        bool changed = a != SimAgent.Speed;
        SimAgent.SetSpeed(a);
        OnSpeed(a);
        if (!fromUser || !changed) return;
        HostBridge.Send("autonomy.set", SimAgent.SpeedName(a));
        switch (a)
        {
            case SimAgent.Autonomy.Pause: Notify("Autonomy paused", "Agents won't act, even when asked. The city holds still.", Bad); break;
            case SimAgent.Autonomy.Play: Notify("Autonomy: on request", "Agents act when you hand them a brief. Nothing runs on its own.", Good); break;
            case SimAgent.Autonomy.Fast: Notify("Autonomy: free will", "Agents may run their routines on their own, inside their trust level. One-way doors still wait for you.", Okay); break;
        }
    }

    void OnSpeed(SimAgent.Autonomy a)
    {
        string on = SimAgent.SpeedName(a);
        foreach (var kv in speedButtons) kv.Value.color = kv.Key == on ? TabOn : TabOff;
    }

    // ---- Modes: Live / Build / Buy / Map -----------------------------------------------------------

    public void SetMode(string id)
    {
        ClosePie();
        if (id == "map" && WebEdition)
        {
            HostBridge.Send("agent.hire", ""); // one district on the website, so Map is the Hire button
            return;
        }
        if (id == "buy" && AgentRoomsDirector.Instance != null)
        {
            HostBridge.Send("buy.open", ""); // objects that give agents abilities (components/BuyPanel)
            return;
        }
        if (id == "build" && AgentRoomsDirector.Instance != null)
        {
            AgentRoomsDirector.Instance.OpenBuildMenu(); // the kit's room list and blueprint tools
            return;
        }
        if (id == "build")
        {
            // Build mode is Claude Code's construction site.
            if (navigator != null)
            {
                navigator.GoToConstruction();
                Notify("Build mode", "Claude Code's construction site: channels are job sites, sessions are crews, routines are cranes.", TabOn);
            }
            else LoadScene(HQScene, "construction");
            return;
        }
        mode = id;
        if (buyPanel != null) buyPanel.SetActive(id == "buy");
        if (mapPanel != null) mapPanel.SetActive(id == "map");
        if (id == "buy") FillBuy();
        HighlightMode();
    }

    void HighlightMode()
    {
        foreach (var kv in modeButtons) kv.Value.color = kv.Key == mode ? TabOn : new Color(0.07f, 0.08f, 0.11f, 0.92f);
    }

    void FillBuy()
    {
        foreach (var i in items) if (i != null) Destroy(i);
        items.Clear();
        var m = tower != null ? tower.Manifest : null;
        if (itemTemplate == null || m == null) return;
        var list = new List<(string label, string kind, string about)>();
        if (m.catalog?.skills != null) foreach (var s in m.catalog.skills) list.Add((s.label, s.kind == "tool" ? "Tool" : "Skill", $"{s.label}: a {s.kind} agents can be given. Assign it from an agent's computer."));
        if (m.objects != null) foreach (var o in m.objects) list.Add((o.label, "Object", o.description));
        var size = itemTemplate.sizeDelta;
        var grid = (RectTransform)itemTemplate.parent;           // Items (scroll content)
        var view = (RectTransform)grid.parent;                   // Grid (viewport)
        int cols = Mathf.Max(1, Mathf.FloorToInt((view.rect.width + 10f) / (size.x + 10f)));
        grid.sizeDelta = new Vector2(grid.sizeDelta.x, Mathf.CeilToInt(list.Count / (float)cols) * (size.y + 10f));
        grid.anchoredPosition = Vector2.zero;
        for (int i = 0; i < list.Count; i++)
        {
            var (label, kind, about) = list[i];
            var go = Instantiate(itemTemplate.gameObject, grid);
            go.SetActive(true);
            ((RectTransform)go.transform).anchoredPosition = new Vector2((i % cols) * (size.x + 10f), -(i / cols) * (size.y + 10f));
            Set(go, "Label", label);
            Set(go, "Kind", kind);
            Set(go, "Icon", Initial(label));
            go.GetComponent<Button>()?.onClick.AddListener(() => { if (buyDetail != null) buyDetail.text = about; });
            items.Add(go);
        }
        if (buyDetail != null) buyDetail.text = "Skills, tools and office objects your agents can use. Tap one to read about it. Buying (installing plugins) comes with the agent pipeline.";
    }

    // ---- Pie menu -------------------------------------------------------------------------------------

    public const string HQScene = "Simgentic_HQ";
    public const string RoomsScene = "Simgentic_Rooms";

    /// <summary>
    /// The website edition: single agents in their rooms. The city (Agency tower, Commerce,
    /// construction) belongs to the desktop app, so every way into it is hidden and HQ loads are
    /// refused. Static so it holds across scene loads; the host sends it once at boot.
    /// </summary>
    public static bool WebEdition { get; private set; }

    /// <summary>The public demo ("demo"): the website, with office hours all day so visitors never find it asleep.</summary>
    public static bool DemoEdition { get; private set; }

    public static void SetEdition(string edition)
    {
        DemoEdition = edition == "demo";
        WebEdition = edition == "web" || DemoEdition;
        Instance?.ApplyEdition();
    }

    void ApplyEdition()
    {
        if (!WebEdition) return;
        AdaptScaler(true);
        if (mapPanel != null)
            foreach (var n in new[] { "Dist_HQ", "Dist_Commerce", "Dist_Construction" })
            {
                var t = mapPanel.transform.Find(n);
                if (t != null) t.gameObject.SetActive(false);
            }
        if (menuPanel != null)
        {
            var refresh = menuPanel.transform.Find("Btn_Refresh");
            if (refresh != null) refresh.gameObject.SetActive(false);
            // The website has no classic room: that button becomes Usage & credits.
            var classic = Btn(menuPanel, "Btn_Classic");
            if (classic != null && !usageButtonReady)
            {
                usageButtonReady = true;
                classic.onClick.RemoveAllListeners();
                classic.onClick.AddListener(() => { menuPanel.SetActive(false); HostBridge.Send("usage.open", ""); });
                var label = classic.GetComponentInChildren<TMP_Text>(true);
                if (label != null) label.text = "Usage & credits";
            }
        }
        if (menuPanel != null)
        {
            var body = Txt(menuPanel, "Body");
            if (body != null) body.text = WebHelp;
        }
        // There is only one place to be, so no lot chip (the host's name button sits there), and
        // Live has nothing to return from: Build, Buy and Hire each open and close themselves.
        var lot = root != null ? root.Find("FloorHud") : null;
        if (lot != null) lot.gameObject.SetActive(false);
        var live = Child(modeBar, "Mode_live");
        if (live != null) live.gameObject.SetActive(false);
        var hire = Child(modeBar, "Mode_map")?.GetComponentInChildren<TMP_Text>(true);
        if (hire != null) hire.text = "Hire";
        if (mapPanel != null) mapPanel.SetActive(false);
        CloseGaps(menuPanel);
    }

    bool usageButtonReady;
    readonly HashSet<GameObject> closedPanels = new HashSet<GameObject>();

    /// <summary>
    /// Restack a panel's visible buttons top to bottom at their smallest original spacing, so
    /// hiding some (website edition) leaves no holes. The HUD builder places buttons by anchors
    /// (fractions of the panel), so that's what moves. Direct children with a Button only.
    /// </summary>
    void CloseGaps(GameObject panel)
    {
        if (panel == null || !closedPanels.Add(panel)) return; // once per panel: anchors are moved
        var all = new List<RectTransform>();
        foreach (Transform c in panel.transform)
            if (c.GetComponent<Button>() != null && c.name != "CloseButton" && c is RectTransform rt) all.Add(rt);
        if (all.Count < 2) return;
        all.Sort((a, b) => b.anchorMax.y.CompareTo(a.anchorMax.y)); // top first
        float step = float.MaxValue;
        for (int i = 1; i < all.Count; i++)
        {
            float d = all[i - 1].anchorMax.y - all[i].anchorMax.y;
            if (d > 0.001f) step = Mathf.Min(step, d);
        }
        if (step == float.MaxValue) return;
        float top = all[0].anchorMax.y;
        foreach (var rt in all)
        {
            if (!rt.gameObject.activeSelf) continue;
            float h = rt.anchorMax.y - rt.anchorMin.y;
            rt.anchorMax = new Vector2(rt.anchorMax.x, top);
            rt.anchorMin = new Vector2(rt.anchorMin.x, top - h);
            top -= step;
        }
    }

    const string WebHelp =
        "Each agent lives in its own room. Tap one to talk, give it a work order or check its memory. " +
        "Build adds rooms; Hire brings in another agent. The clock sets agent life: Play and Fast let agents rest, " +
        "practise and learn between jobs. The money at the top is what your agents have spent this month: " +
        "tap it for usage, your budget and credits.";

    /// <summary>Open the Rooms district, reloading it if it's already open so a new room loads.</summary>
    public static void OpenRoomsScene() => LoadScene(RoomsScene, null);

    static void LoadScene(string scene, string district)
    {
        if (WebEdition && scene == HQScene) scene = RoomsScene; // no city on the website
        if (!Application.CanStreamedLevelBeLoaded(scene)) { Debug.LogWarning($"[Hud] Scene {scene} is not in the build."); return; }
        SimSelection.Clear();
        CityNavigator.StartDistrict = district;
        SceneManager.LoadScene(scene);
    }

    public void OpenPie(Vector2 screen, SimAgent sim)
    {
        if (sim == null || sim.Profile == null) return;
        if (sim.Profile.id.StartsWith("crew:") || sim.Profile.id.StartsWith("foreman:"))
        {
            // Construction workers have their own menu (ConstructionDistrict).
            FindAnyObjectByType<ConstructionDistrict>()?.Tapped(screen, sim, null);
            return;
        }
        var acts = sim.kind == SimAgent.Kind.Coworker ? CoworkerActions(sim)
                 : !string.IsNullOrEmpty(sim.Profile.agentKind) ? RoomAgentActions(sim)
                 : AgentActions(sim);
        OpenMenu(screen, sim.Profile.name, acts);
    }

    /// <summary>The interaction pie with any set of options (agents, coworkers, rooms).</summary>
    public void OpenMenu(Vector2 screen, string head, List<(string label, Action run)> acts)
    {
        if (pieMenu == null || acts == null || acts.Count == 0) return;
        foreach (var o in options) if (o != null) Destroy(o);
        options.Clear();
        pieMenu.SetActive(true);
        pieMenu.transform.SetAsLastSibling();
        RectTransformUtility.ScreenPointToLocalPointInRectangle(root, screen, null, out var local);
        var half = root.rect.size * 0.5f;
        local.x = Mathf.Clamp(local.x, -half.x + 420f, half.x - 420f);
        local.y = Mathf.Clamp(local.y, -half.y + 260f, half.y - 280f);
        pieCenter.anchoredPosition = local;
        if (pieHead != null) pieHead.text = head;

        float radius = 215f;
        for (int i = 0; i < acts.Count; i++)
        {
            float a = Mathf.PI * 0.5f - i * (Mathf.PI * 2f / acts.Count);
            var go = Instantiate(optionTemplate.gameObject, optionTemplate.parent);
            go.SetActive(true);
            ((RectTransform)go.transform).anchoredPosition = new Vector2(Mathf.Cos(a) * radius * 1.3f, Mathf.Sin(a) * radius * 0.9f);
            Set(go, "Label", acts[i].label);
            var act = acts[i].run;
            go.GetComponent<Button>()?.onClick.AddListener(() => { ClosePie(); act(); });
            options.Add(go);
        }
    }

    public void ClosePie()
    {
        if (pieMenu != null) pieMenu.SetActive(false);
    }

    List<(string label, Action run)> AgentActions(SimAgent sim)
    {
        var p = sim.Profile;
        return new List<(string, Action)>
        {
            ("Assign a brief…", () => HostBridge.Send("work.open", StageRunner.AgentIdOf(p) ?? "")),
            ("How's it going?", () => { sim.Play("Talking"); Notify($"{p.name}", $"\"I'm feeling {p.mood.ToLowerInvariant()}. {p.moodReason}\"", p.moodColor); }),
            ("Show my work", () => navigator?.OpenObject("outbox", p.slot)),
            ("Open the files", () => navigator?.OpenObject("file-room", null)),
            ("Call a meeting…", () => navigator?.OpenObject("meeting-room", null)),
            ("Promote…", () => HostBridge.Send("work.trust", StageRunner.AgentIdOf(p) ?? "")),
            ("Work history", () => HostBridge.Send("work.history", StageRunner.AgentIdOf(p) ?? "")),
        };
    }

    // Single-function agents living in a room (Rooms district).
    List<(string label, Action run)> RoomAgentActions(SimAgent sim)
    {
        var p = sim.Profile;
        var list = new List<(string, Action)>();
        if (p.standby)
        {
            // Not hired: grey, doing nothing with AI. Hiring lights them up.
            var kind = AgentRoomsDirector.Instance?.Kind(p.agentKind);
            list.Add(($"Hire the {p.name.ToLowerInvariant()}", () => { HostBridge.Send("agent.hire.kind", p.agentKind); Notify($"Hiring the {p.name.ToLowerInvariant()}", "Setting up their room…", TabOn); }));
            list.Add(("What do you do?", () => { sim.Play("Talking"); Notify(p.name, $"\"{kind?.tagline ?? p.subtitle}\"", p.moodColor); }));
            return list;
        }
        foreach (var a in p.actions)
        {
            switch (a)
            {
                case "practice-call": list.Add(("Practice a call", () => OpenPhone(Household.MemberName))); break;
                case "messages": list.Add(("Messages", () => HostBridge.Send("agent.messages", p.agentKind))); break;
                case "contacts": list.Add(("Contacts", () => HostBridge.Send("agent.contacts", p.agentKind))); break;
                case "talk": list.Add(($"Talk to the {p.name.ToLowerInvariant()}", () => { sim.Play("Talking"); HostBridge.Send("agent.talk", p.agentKind); })); break;
            }
        }
        list.Add(("Give a work order…", () => HostBridge.Send("work.open", "kind:" + p.agentKind)));
        list.Add(("Promote…", () => HostBridge.Send("work.trust", "kind:" + p.agentKind)));
        list.Add(("How's it going?", () => { sim.Play("Talking"); Notify(p.name, $"\"I'm feeling {p.mood.ToLowerInvariant()}. {p.moodReason}\"", p.moodColor); }));
        list.Add(("Move out", () =>
        {
            var dir = AgentRoomsDirector.Instance;
            if (dir != null && dir.TryRoomOf(sim, out var room)) { dir.MoveOut(room); Notify($"{p.name} moved out", "The room is free again. Tap it to choose someone new.", Okay); }
        }));
        return list;
    }

    /// <summary>The Secretary's phone: the host opens a practice call (no phone line yet).</summary>
    public void OpenPhone(string owner)
    {
        HostBridge.Send("agent.call", "secretary");
        Notify("Practice call", $"Pretend to call {owner}. The Secretary answers; you play the caller.", TabOn);
    }

    List<(string label, Action run)> CoworkerActions(SimAgent sim)
    {
        var p = sim.Profile;
        var brain = sim.GetComponent<CoworkerSim>();
        Vector3? cam = Camera.main != null ? Camera.main.transform.position : (Vector3?)null;
        return new List<(string, Action)>
        {
            ("Reopen our chat", () => { HostBridge.Send("chat.open", p.chatId); Notify("Opening the chat", $"{p.name} is waiting in your claude.ai chat.", TabOn); }),
            ("What did we talk about?", () => { brain?.React("Talking", 4f, cam); Notify(p.name, p.traits.Count > 0 ? $"\"We talked about {LastDetail(p)}.\"" : "\"Oh, this and that.\"", p.moodColor); }),
            ("Wave", () => { brain?.React("Victory", 3f, cam); Notify(p.name, "Waved back!", Good); }),
            ("Invite to an Agency…", () => Notify("Recruiting", $"Moving {p.name}'s chat into a Project (and its Agency) comes with the agent pipeline.", Okay)),
            ("Hang out here", () => Notify(p.name, p.career.Count > 0 ? p.career[0].detail : "", p.color)),
        };
    }

    static string LastDetail(SimProfile p)
    {
        foreach (var t in p.traits) if (t.label == "Talks about" && !string.IsNullOrEmpty(t.detail)) return t.detail.ToLowerInvariant();
        return "a bit of everything";
    }

    // ---- Notifications ------------------------------------------------------------------------------------

    public void Notify(string title, string body, Color accent)
    {
        if (noteTemplate == null) { Debug.Log($"[Hud] {title}: {body}"); return; }
        var go = Instantiate(noteTemplate.gameObject, noteTemplate.parent);
        go.SetActive(true);
        Set(go, "Title", title);
        Set(go, "Body", body);
        var bar = go.transform.Find("Accent")?.GetComponent<Image>();
        if (bar != null) bar.color = accent;
        go.GetComponent<Button>()?.onClick.AddListener(() => Dismiss(go));
        notes.Insert(0, go);
        while (notes.Count > 3) { Destroy(notes[notes.Count - 1]); notes.RemoveAt(notes.Count - 1); }
        Layout();
        StartCoroutine(Expire(go, 7f));
    }

    void Layout()
    {
        float y = 0f;
        foreach (var n in notes)
        {
            if (n == null) continue;
            var rt = (RectTransform)n.transform;
            rt.anchoredPosition = new Vector2(0f, y);
            y -= rt.sizeDelta.y + 10f;
        }
    }

    IEnumerator Expire(GameObject go, float seconds)
    {
        yield return new WaitForSecondsRealtime(seconds);
        Dismiss(go);
    }

    void Dismiss(GameObject go)
    {
        if (go == null) return;
        notes.Remove(go);
        Destroy(go);
        Layout();
    }

    // ---- Helpers ----------------------------------------------------------------------------------------------

    static string Initial(string name)
    {
        if (string.IsNullOrEmpty(name)) return "?";
        foreach (var ch in name) if (char.IsLetterOrDigit(ch)) return char.ToUpperInvariant(ch).ToString();
        return name.Substring(0, 1);
    }

    static void Toggle(GameObject go) { if (go != null) go.SetActive(!go.activeSelf); }

    GameObject Find(string name)
    {
        var t = root.Find(name);
        if (t == null) Debug.LogWarning($"[Hud] '{name}' not found under {root.name}.");
        return t != null ? t.gameObject : null;
    }

    static Transform Child(GameObject parent, string path) => parent != null ? parent.transform.Find(path) : null;
    static TMP_Text Txt(GameObject p, string path) => Child(p, path)?.GetComponent<TMP_Text>();
    static Image Img(GameObject p, string path) => Child(p, path)?.GetComponent<Image>();
    static Button Btn(GameObject p, string path) => Child(p, path)?.GetComponent<Button>();
    static RectTransform Rect(GameObject p, string path) => Child(p, path) as RectTransform;

    static void Set(GameObject go, string child, string text)
    {
        var t = go.transform.Find(child)?.GetComponent<TMP_Text>();
        if (t != null) { t.text = text ?? ""; t.gameObject.SetActive(!string.IsNullOrEmpty(text)); }
    }
}
