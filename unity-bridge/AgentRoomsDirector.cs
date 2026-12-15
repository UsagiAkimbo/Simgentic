using System;
using System.Collections.Generic;
using RoomBuildingStarterKit.BuildSystem;
using RoomBuildingStarterKit.Common;
using RoomBuildingStarterKit.Components;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;

/// <summary>
/// Stage 2: the Rooms district (Simgentic_Rooms, built on the Room Building Starter Kit). New
/// users start here: build a room with the kit's blueprint tools, then choose who moves in, a
/// single-function agent (Secretary, Health Aide, HR Generalist; templates/agents.json). The agent
/// lives in the room: it idles and strolls between the room's floor tiles, and its tools sit on
/// the furniture (the Secretary gets a desk phone). Rooms can later join suites and floors.
///
/// Storage: the kit's saves (it autosaves "AutoSave" after every build) and who lives where are
/// kept per household member, in browser storage for now (PlayerPrefs, IndexedDB in WebGL).
/// The web host can take this over later through SaveHelper's overrides.
/// </summary>
[DefaultExecutionOrder(-1000)] // set the kit's save hooks before its SaveLoader wakes up
public class AgentRoomsDirector : MonoBehaviour, StageRunner.IStationProvider
{
    [SerializeField] GameObject simPrefab;
    [SerializeField] RuntimeAnimatorController simController;
    [SerializeField] float simScale = 0.95f;
    [SerializeField] GameObject phonePrefab;
    [SerializeField] float phoneScale = 0.5f;
    [SerializeField] float scanSeconds = 0.5f;

    public static AgentRoomsDirector Instance { get; private set; }

    class Occupant
    {
        public Guid roomId;
        public string kind;
        public GameObject room;
        public SimAgent sim;
        public GameObject phone;
        public readonly List<Vector3> tiles = new List<Vector3>();
        public float strollTimer;
    }

    [Serializable] class Assignment { public string roomId; public string kind; }
    [Serializable] class AssignmentList { public List<Assignment> rooms = new List<Assignment>(); }

    readonly Dictionary<Guid, Occupant> occupants = new Dictionary<Guid, Occupant>();
    readonly Dictionary<Guid, string> assignments = new Dictionary<Guid, string>();
    readonly HashSet<Guid> announced = new HashSet<Guid>();
    TowerFloors.CityManifest manifest;
    float scanTimer;
    Vector2 pressPos; bool pressing;
    readonly List<RaycastResult> uiHits = new List<RaycastResult>();

    string Key(string name) => $"sg.{Household.MemberId}.{name}";

    public IEnumerable<SimAgent> Agents
    {
        get { foreach (var o in occupants.Values) if (o.sim != null) yield return o.sim; }
    }

    // ---- Lifecycle -----------------------------------------------------------------------------

    void Awake()
    {
        Instance = this;
        SaveHelper.LoadOverride = name =>
            name == "AutoSave" && Household.HostRoomsFor(Household.MemberId) ? Household.RoomsSave : PlayerPrefs.GetString(Key("kit." + name), "");
        SaveHelper.SaveOverride = (name, content) =>
        {
            PlayerPrefs.SetString(Key("kit." + name), content);
            PlayerPrefs.Save();
            if (name == "AutoSave" && Household.HostRoomsFor(Household.MemberId))
            {
                Household.RoomsSave = content;
                HostBridge.Send("rooms.save", content); // the host keeps it per member (app/api/rooms)
            }
        };
        SaveHelper.AutoLoadFile = "AutoSave";
        Household.PlacedChanged += OnPlacedChanged;
        LoadAssignments();
        if (!string.IsNullOrEmpty(BridgeReceiver.PendingCityManifest))
        {
            try { manifest = JsonUtility.FromJson<TowerFloors.CityManifest>(BridgeReceiver.PendingCityManifest); }
            catch (Exception e) { Debug.LogWarning($"[Rooms] Manifest unreadable: {e.Message}"); }
        }
    }

    void Start()
    {
        int saved = assignments.Count;
        SimsHud.Instance?.Notify(
            "Your rooms",
            saved > 0 ? $"Welcome back, {Household.MemberName}. {saved} agent{(saved == 1 ? " lives" : "s live")} here."
                      : "Build a room (the blueprint button), add a door, then choose who moves in.",
            new Color(0.27f, 0.78f, 0.98f));
    }

    void OnDestroy()
    {
        Household.PlacedChanged -= OnPlacedChanged;
        if (Instance != this) return;
        Instance = null;
        SaveHelper.LoadOverride = null;
        SaveHelper.SaveOverride = null;
        SaveHelper.AutoLoadFile = null;
    }

    void Update()
    {
        scanTimer -= Time.unscaledDeltaTime;
        if (scanTimer <= 0f) { scanTimer = scanSeconds; Scan(); }
        HandleTaps();
        Stroll();
    }

    // ---- Agent kinds ---------------------------------------------------------------------------

    public TowerFloors.AgentKindDef Kind(string id)
    {
        var kinds = manifest?.catalog?.agentKinds;
        if (kinds != null) foreach (var k in kinds) if (k.id == id) return k;
        foreach (var k in DefaultKinds) if (k.id == id) return k;
        return null;
    }

    public IEnumerable<TowerFloors.AgentKindDef> Kinds
    {
        get
        {
            var kinds = manifest?.catalog?.agentKinds;
            return kinds != null && kinds.Length > 0 ? kinds : DefaultKinds;
        }
    }

    // Used when Unity runs without the host's manifest (Editor play, tests).
    static readonly TowerFloors.AgentKindDef[] DefaultKinds =
    {
        new TowerFloors.AgentKindDef { id = "secretary", title = "Secretary", tagline = "Answers your calls: family rings through, robocalls and scammers don't.", color = "#E8A33D",
            skills = new[] { "Call screening", "Messages", "Contacts", "Do-Not-Call requests", "Scam awareness" }, objects = new[] { "telephone", "inbox", "file-box", "notepad" },
            actions = new[] { "practice-call", "messages", "contacts", "talk" } },
        new TowerFloors.AgentKindDef { id = "health-aide", title = "Health Aide", tagline = "Keeps track of medications, appointments and questions for the doctor.", color = "#3BD1A0",
            skills = new[] { "Medication schedule", "Refill reminders", "Appointments", "Visit preparation" }, objects = new[] { "calendar", "notepad" }, actions = new[] { "talk" } },
        new TowerFloors.AgentKindDef { id = "hr-generalist", title = "HR Generalist", tagline = "Policies, hiring, onboarding and employee questions, by the book.", color = "#7FB0F0",
            skills = new[] { "Policies & handbooks", "Job descriptions", "Interview guides", "Onboarding" }, objects = new[] { "inbox", "computer" }, actions = new[] { "talk" } },
    };

    // ---- Rooms → occupants ---------------------------------------------------------------------

    void Scan()
    {
        var seen = new HashSet<Guid>();
        foreach (var office in FindObjectsByType<OfficeController>(FindObjectsInactive.Exclude))
        {
            if (office.Rooms == null) continue;
            foreach (var r in office.Rooms)
            {
                if (r?.Room == null) continue;
                var real = r.Room.GetComponent<RealRoom>();
                bool built = real != null && real.RealRoomContainer != null && real.RealRoomContainer.activeInHierarchy;
                var id = r.RoomID;
                seen.Add(id);
                occupants.TryGetValue(id, out var occ);

                if (!built)
                {
                    // Being edited: the agent steps out until the room is finished.
                    if (occ?.sim != null) occ.sim.gameObject.SetActive(false);
                    continue;
                }
                if (assignments.TryGetValue(id, out var kind))
                {
                    if (occ == null) occ = MoveIn(id, kind, r.Room, real);
                    else if (occ.sim != null && !occ.sim.gameObject.activeSelf) { RefreshTiles(occ, real); occ.sim.gameObject.SetActive(true); PlaceInRoom(occ); }
                }
                else if (announced.Add(id))
                {
                    SimsHud.Instance?.Notify("A room is ready", "Tap the new room to choose who moves in.", new Color(0.36f, 0.82f, 0.44f));
                }
            }
        }

        // Rooms that were sold or deleted: their agents move out.
        var gone = new List<Guid>();
        foreach (var id in occupants.Keys) if (!seen.Contains(id)) gone.Add(id);
        foreach (var id in gone) MoveOut(id, false);

        if (occupants.Count != shownHousehold)
        {
            shownHousehold = occupants.Count;
            SimsHud.Instance?.ShowHousehold(new List<SimAgent>(Agents), "Your agents");
        }
    }

    int shownHousehold = -1;

    Occupant MoveIn(Guid id, string kindId, GameObject room, RealRoom real)
    {
        var kind = Kind(kindId);
        if (kind == null || simPrefab == null) return null;
        var occ = new Occupant { roomId = id, kind = kindId, room = room };
        RefreshTiles(occ, real);

        var go = Instantiate(simPrefab, transform);
        go.name = "RoomAgent_" + kindId;
        go.transform.localScale = Vector3.one * simScale;
        var anim = go.GetComponentInChildren<Animator>();
        if (anim == null) anim = go.AddComponent<Animator>();
        anim.runtimeAnimatorController = simController;
        anim.applyRootMotion = false;
        var col = go.AddComponent<CapsuleCollider>();
        col.center = new Vector3(0f, 0.95f, 0f); col.height = 1.9f; col.radius = 0.6f; // generous: easy to tap

        var sim = go.AddComponent<SimAgent>();
        sim.kind = SimAgent.Kind.Agent;
        sim.simId = "room:" + id;
        sim.animator = anim;
        sim.body = go.GetComponentInChildren<Renderer>();
        sim.walkSpeed = 1.1f;
        sim.idlePool = new[] { "Idle", "Weight Shift", "Thinking", "Looking Around", "Talking" };
        sim.Profile = SimProfile.ForRoomAgent(kind, id.ToString(), occ.tiles.Count, manifest?.household);
        sim.Tint(sim.Profile.color);
        occ.sim = sim;
        PlaceInRoom(occ);

        occupants[id] = occ;
        ApplyObjects(occ);
        return occ;
    }

    // ---- Placed objects (Buy mode) ---------------------------------------------------------------
    // Objects the member placed in this agent's room (Household.HasObject). Today: the telephone,
    // which gives the Secretary her phone line; tapping it opens the line's panel on the host.
    void ApplyObjects(Occupant occ)
    {
        if (occ?.sim == null) return;
        bool want = phonePrefab != null && Household.HasObject("telephone", occ.kind);
        if (want && occ.phone == null)
        {
            occ.phone = Instantiate(phonePrefab, transform);
            occ.phone.name = "Telephone_" + occ.kind;
            occ.phone.transform.localScale = Vector3.one * phoneScale;
            occ.phone.transform.position = DeskSpot(occ);
            var it = occ.phone.AddComponent<Interactable>();
            it.objectId = "telephone";
            it.slot = occ.kind;
            if (!occ.phone.TryGetComponent<Collider>(out _)) occ.phone.AddComponent<BoxCollider>().size = Vector3.one * 1.2f;
            SimsHud.Instance?.Notify("Telephone placed", $"The {Kind(occ.kind)?.title ?? occ.kind} has a phone line. Tap the phone to set it up.", new Color(0.27f, 0.78f, 0.98f));
        }
        else if (!want && occ.phone != null)
        {
            Destroy(occ.phone);
            occ.phone = null;
        }
    }

    // Where a placed object sits: on top of whatever stands in the middle of the room (the desk, in
    // the furnished templates), found by looking straight down; the bare floor if nothing's there.
    Vector3 DeskSpot(Occupant occ)
    {
        if (occ.tiles.Count == 0) return occ.sim.transform.position + Vector3.up * 0.05f;
        var c = Vector3.zero;
        foreach (var t in occ.tiles) c += t;
        c /= occ.tiles.Count;
        var hits = Physics.RaycastAll(c + Vector3.up * 6f, Vector3.down, 12f);
        Array.Sort(hits, (x, y) => x.distance.CompareTo(y.distance));
        foreach (var h in hits)
        {
            if (h.collider.isTrigger || h.point.y > c.y + 1.6f) continue;            // not a desk: too high or not solid
            if (h.collider.GetComponentInParent<SimAgent>() != null) continue;      // not on someone's head
            if (h.collider.GetComponentInParent<Interactable>() != null) continue;  // nor on another object
            return h.point + Vector3.up * 0.02f;
        }
        return c;
    }

    void OnPlacedChanged()
    {
        foreach (var o in occupants.Values) ApplyObjects(o);
    }

    // The room's floor tiles, from its blueprint (the kit merges the built floor into one mesh, so
    // its renderers can't be counted). Each tile is 2 m; FloorTransform sits at the tile's lower-left.
    void RefreshTiles(Occupant occ, RealRoom real)
    {
        occ.tiles.Clear();
        var bp = occ.room != null ? occ.room.GetComponent<BluePrint>() : null;
        if (bp?.BluePrintFloorEntities == null) return;
        foreach (var fe in bp.BluePrintFloorEntities)
        {
            var t = fe?.FloorTransform;
            if (t == null) continue;
            var r = t.GetComponentInChildren<Renderer>();
            Vector3 c = r != null && r.bounds.size.sqrMagnitude > 0.01f ? r.bounds.center : t.position + new Vector3(1f, 0f, 1f);
            float y = (r != null ? r.bounds.max.y : t.position.y) + 0.2f; // REALROOM_LAYER_OFFSET_Y: the room floor sits just above the office floor
            occ.tiles.Add(new Vector3(c.x, y, c.z));
        }
    }

    void PlaceInRoom(Occupant occ)
    {
        if (occ.sim == null) return;
        Vector3 p = occ.room.transform.position;
        if (occ.tiles.Count > 0)
        {
            p = Vector3.zero;
            foreach (var t in occ.tiles) p += t;
            p /= occ.tiles.Count;
            // Stand on the tile nearest the centre (rooms can be L-shaped).
            float best = float.MaxValue; Vector3 pick = p;
            foreach (var t in occ.tiles) { float d = (t - p).sqrMagnitude; if (d < best) { best = d; pick = t; } }
            p = pick;
        }
        occ.sim.transform.position = p;
        occ.strollTimer = UnityEngine.Random.Range(6f, 12f);
    }

    void Stroll()
    {
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        if (dt <= 0f) return;
        foreach (var occ in occupants.Values)
        {
            if (occ.sim == null || !occ.sim.isActiveAndEnabled || occ.sim.Walking || occ.tiles.Count < 2) continue;
            if (SimSelection.Current == occ.sim) continue; // stay put while you're looking at them
            if (StageRunner.IsBusy(occ.sim)) continue;     // working a work order: StageRunner moves them
            occ.strollTimer -= dt;
            if (occ.strollTimer > 0f) continue;
            occ.strollTimer = UnityEngine.Random.Range(8f, 16f);
            var t = occ.tiles[UnityEngine.Random.Range(0, occ.tiles.Count)];
            occ.sim.WalkPath(new[] { t });
        }
    }

    // Work-order stations (StageRunner) inside the agent's own room: the tile nearest the room's
    // centre is the desk; the other stages spread over the remaining tiles, around the room.
    public bool TryStation(SimAgent sim, string stage, out Vector3 point)
    {
        point = default;
        foreach (var occ in occupants.Values)
        {
            if (occ.sim != sim || occ.tiles.Count == 0) continue;
            var c = Vector3.zero;
            foreach (var t in occ.tiles) c += t;
            c /= occ.tiles.Count;
            var sorted = new List<Vector3>(occ.tiles);
            sorted.Sort((a, b) => (a - c).sqrMagnitude.CompareTo((b - c).sqrMagnitude));
            int i;
            switch (stage)
            {
                case "premise": i = 1; break;
                case "build": i = 2; break;
                case "verify": i = 3; break;
                case "approve": i = 4; break;
                case "done": i = 5; break;
                default: i = 0; break;
            }
            // Past the centre tile, pick from the outer half so each stage is a visible walk.
            if (i > 0 && sorted.Count > 2)
            {
                int outer = sorted.Count / 2;
                int span = sorted.Count - outer;
                i = outer + (i * 7) % Mathf.Max(1, span);
                i = Mathf.Clamp(i, 0, sorted.Count - 1);
            }
            else i = Mathf.Min(i, sorted.Count - 1);
            point = sorted[i];
            return true;
        }
        return false;
    }

    /// <summary>Build mode: open the kit's room list (choose a room type, then draw its blueprint).</summary>
    public void OpenBuildMenu()
    {
        var ui = RoomBuildingStarterKit.UI.InGameUI.inst;
        if (ui != null) ui.OnBuildRoomButtonClicked();
        else SimsHud.Instance?.Notify("Build mode", "The room tools aren't loaded in this scene.", new Color(0.93f, 0.78f, 0.25f));
    }

    public void Assign(Guid roomId, string kindId)
    {
        assignments[roomId] = kindId;
        SaveAssignments();
        var kind = Kind(kindId);
        SimsHud.Instance?.Notify($"{kind?.title ?? kindId} moved in", kind?.tagline ?? "", SimProfile.ParseColor(kind?.color, Color.white));
        scanTimer = 0f;
    }

    public void MoveOut(Guid roomId, bool forget = true)
    {
        if (occupants.TryGetValue(roomId, out var occ))
        {
            if (SimSelection.Current == occ.sim) SimSelection.Clear();
            if (occ.sim != null) Destroy(occ.sim.gameObject);
            if (occ.phone != null) Destroy(occ.phone);
            occupants.Remove(roomId);
        }
        if (forget && assignments.Remove(roomId)) SaveAssignments();
        announced.Remove(roomId);
    }

    public bool TryRoomOf(SimAgent sim, out Guid roomId)
    {
        foreach (var kv in occupants) if (kv.Value.sim == sim) { roomId = kv.Key; return true; }
        roomId = Guid.Empty;
        return false;
    }

    // ---- Taps: agents and empty rooms ----------------------------------------------------------

    void HandleTaps()
    {
        var pointer = Pointer.current;
        if (pointer == null) return;
        Vector2 pos = pointer.position.ReadValue();
        if (pointer.press.wasPressedThisFrame) { pressing = !OverUI(pos); pressPos = pos; return; }
        if (!pressing || !pointer.press.wasReleasedThisFrame) return;
        pressing = false;
        if ((pos - pressPos).sqrMagnitude > 64f) return; // a drag (blueprint or camera), not a tap
        var cam = Camera.main;
        if (cam == null) return;

        var hits = Physics.RaycastAll(cam.ScreenPointToRay(pos), 1000f);
        Array.Sort(hits, (a, b) => a.distance.CompareTo(b.distance));
        foreach (var h in hits)
        {
            var sim = h.collider.GetComponentInParent<SimAgent>();
            if (sim != null && sim.Profile != null)
            {
                SimSelection.Select(sim);
                SimsHud.Instance?.OpenPie(pos, sim);
                return;
            }
            var it = h.collider.GetComponentInParent<Interactable>();
            if (it != null && it.objectId == "telephone")
            {
                HostBridge.Send("object.open", "telephone:" + (string.IsNullOrEmpty(it.slot) ? "secretary" : it.slot));
                return;
            }
        }
        // A finished room: its agent's menu (Sims-style, the room is the target), or who moves in.
        foreach (var h in hits)
        {
            var bp = h.collider.GetComponentInParent<BluePrint>();
            if (bp == null) continue;
            var real = bp.GetComponent<RealRoom>();
            bool built = real != null && real.RealRoomContainer != null && real.RealRoomContainer.activeInHierarchy;
            if (!built) return;
            if (occupants.TryGetValue(bp.RoomID, out var occ) && occ.sim != null && occ.sim.isActiveAndEnabled)
            {
                SimSelection.Select(occ.sim);
                SimsHud.Instance?.OpenPie(pos, occ.sim);
                return;
            }
            if (!assignments.ContainsKey(bp.RoomID)) OfferMoveIn(pos, bp.RoomID);
            return;
        }
    }

    void OfferMoveIn(Vector2 screen, Guid roomId)
    {
        var hud = SimsHud.Instance;
        if (hud == null) return;
        var options = new List<(string, Action)>();
        foreach (var k in Kinds)
        {
            var kind = k;
            options.Add(($"Move in: {kind.title}", () => Assign(roomId, kind.id)));
        }
        hud.OpenMenu(screen, "Who moves in?", options);
    }

    bool OverUI(Vector2 pos)
    {
        var es = EventSystem.current;
        if (es == null) return false;
        uiHits.Clear();
        es.RaycastAll(new PointerEventData(es) { position = pos }, uiHits);
        return uiHits.Count > 0;
    }

    // ---- Persistence ---------------------------------------------------------------------------

    void LoadAssignments()
    {
        assignments.Clear();
        var json = Household.HostRoomsFor(Household.MemberId) ? Household.RoomsOccupants : PlayerPrefs.GetString(Key("occupants"), "");
        if (string.IsNullOrEmpty(json)) return;
        try
        {
            var list = JsonUtility.FromJson<AssignmentList>(json);
            foreach (var a in list.rooms) if (Guid.TryParse(a.roomId, out var g)) assignments[g] = a.kind;
        }
        catch (Exception e) { Debug.LogWarning($"[Rooms] Occupants unreadable: {e.Message}"); }
    }

    void SaveAssignments()
    {
        var list = new AssignmentList();
        foreach (var kv in assignments) list.rooms.Add(new Assignment { roomId = kv.Key.ToString(), kind = kv.Value });
        var json = JsonUtility.ToJson(list);
        PlayerPrefs.SetString(Key("occupants"), json);
        PlayerPrefs.Save();
        if (Household.HostRoomsFor(Household.MemberId))
        {
            Household.RoomsOccupants = json;
            HostBridge.Send("rooms.occupants", json);
        }
    }
}
