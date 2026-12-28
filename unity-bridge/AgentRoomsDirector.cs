using System;
using System.Collections.Generic;
using RoomBuildingStarterKit.BuildSystem;
using RoomBuildingStarterKit.Common;
using RoomBuildingStarterKit.Components;
using TMPro;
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
public partial class AgentRoomsDirector : MonoBehaviour, StageRunner.IStationProvider
{
    [SerializeField] GameObject simPrefab;
    [SerializeField] RuntimeAnimatorController simController;
    [SerializeField] float simScale = 0.95f;
    [SerializeField] GameObject phonePrefab;
    [SerializeField] float phoneScale = 0.5f;
    [SerializeField] GameObject cabinetPrefab;   // the Health Aide's and HR's filing cabinet
    [SerializeField] float cabinetScale = 1f;
    [SerializeField] GameObject easelPrefab;     // the Art Director's easel (the kit's whiteboard)
    [SerializeField] float easelScale = 1f;
    [SerializeField] float wallObjectYaw = 0f;   // turn wall objects so their front faces the room
    [SerializeField] Vector2 glanceEverySeconds = new Vector2(60f, 150f);
    [SerializeField] float scanSeconds = 0.5f;

    public static AgentRoomsDirector Instance { get; private set; }

    class Occupant
    {
        public Guid roomId;
        public string kind;
        public GameObject room;
        public SimAgent sim;
        public readonly Dictionary<string, GameObject> objects = new Dictionary<string, GameObject>();
        public readonly HashSet<int> blocked = new HashSet<int>(); // tiles furniture stands on
        public readonly List<Vector3> tiles = new List<Vector3>();
        public float strollTimer;
        public float glanceTimer;
        public float bubbleTimer;
        public TextMeshPro bubble;
        public bool active = true;        // hired; false = standing by, grey, no AI
        public Light glow;                // hired agents light up
        // The day (AgentRoomsDirector.Routine)
        public Where where = Where.Room;
        public TownVenue venue;           // where they are, or are heading
        public int seat = -1;
        public float routineTimer;
        public int bedtime, wakeup;       // minutes past midnight, a little different for everyone
        public bool hidden;
    }

    enum Where { Room, Out, Venue }

    [Serializable] class Assignment { public string roomId; public string kind; }
    [Serializable] class AssignmentList { public List<Assignment> rooms = new List<Assignment>(); }

    readonly Dictionary<Guid, Occupant> occupants = new Dictionary<Guid, Occupant>();
    readonly Dictionary<Guid, string> assignments = new Dictionary<Guid, string>();
    readonly Dictionary<Guid, string> defaults = new Dictionary<Guid, string>(); // every kind's own room
    readonly HashSet<Guid> announced = new HashSet<Guid>();
    static readonly Color StandbyGrey = new Color(0.42f, 0.43f, 0.46f); // dull grey: visible on the dark room floors, clearly "off"
    TowerFloors.CityManifest manifest;
    float scanTimer;
    Vector2 pressPos; bool pressing;
    readonly List<RaycastResult> uiHits = new List<RaycastResult>();

    string Key(string name) => $"sg.{Household.MemberId}.{name}";

    /// <summary>The hired agents (the grey, unhired ones standing by aren't yours yet).</summary>
    public IEnumerable<SimAgent> Agents
    {
        get { foreach (var o in occupants.Values) if (o.sim != null && o.active) yield return o.sim; }
    }

    int ActiveCount { get { int n = 0; foreach (var o in occupants.Values) if (o.sim != null && o.active) n++; return n; } }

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

    // The kit's own toolbar: its gear opens the kit's pause menu ("Room Building Starter Kit", with
    // Exit and Main Menu) and its floor button repeats our Build. The blueprint tools shown while
    // building a room are separate panels and stay.
    static void HideKitToolbar()
    {
        var ui = RoomBuildingStarterKit.UI.InGameUI.inst;
        var bar = ui != null ? ui.transform.Find("ToolBarBackground") : null;
        if (bar != null) bar.gameObject.SetActive(false);
        else Debug.LogWarning("[Rooms] The kit's toolbar wasn't found, so it couldn't be hidden.");
    }

    void Start()
    {
        HideKitToolbar();
        int saved = assignments.Count;
        SimsHud.Instance?.Notify(
            "Your rooms",
            saved > 0 ? $"Welcome back, {Household.MemberName}. {saved} agent{(saved == 1 ? " works" : "s work")} for you; the grey ones are waiting to be hired."
                      : "Every agent has a room here. The grey ones aren't hired yet: tap one to hire it.",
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
        Glance();
        Routine();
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
            skills = new[] { "Medication schedule", "Refill reminders", "Appointments", "Visit preparation" }, objects = new[] { "filing-cabinet", "calendar", "notepad" }, actions = new[] { "talk" } },
        new TowerFloors.AgentKindDef { id = "hr-generalist", title = "HR Generalist", tagline = "Policies, hiring, onboarding and employee questions, by the book.", color = "#7FB0F0",
            skills = new[] { "Policies & handbooks", "Job descriptions", "Interview guides", "Onboarding" }, objects = new[] { "filing-cabinet", "inbox", "computer" }, actions = new[] { "talk" } },
        new TowerFloors.AgentKindDef { id = "art-director", title = "Art Director", tagline = "Turns your ideas into images: flyers, characters, product shots and scenes, in a consistent style.", color = "#E35DA0",
            skills = new[] { "Image making", "Style consistency", "Prompt craft", "Visual briefs" }, objects = new[] { "easel", "notepad", "file-box" }, actions = new[] { "talk" } },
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
                // Who belongs here: the agent moved in, or (a default room nobody's hired for) that
                // kind's agent, standing by in grey.
                string kind = null; bool active = false;
                if (assignments.TryGetValue(id, out var hiredKind)) { kind = hiredKind; active = true; }
                else if (defaults.TryGetValue(id, out var spare) && !assignments.ContainsValue(spare)) kind = spare;

                if (occ != null && (kind == null || occ.kind != kind || occ.active != active))
                {
                    MoveOut(id, false); // hired, moved out or replaced: start them over
                    occ = null;
                }
                if (kind != null)
                {
                    if (occ == null) occ = MoveIn(id, kind, r.Room, real, active);
                    else if (occ.sim != null && !occ.sim.gameObject.activeSelf) { LeaveVenue(occ); RefreshTiles(occ, real); occ.sim.gameObject.SetActive(true); PlaceInRoom(occ); occ.where = Where.Room; occ.venue = null; }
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

        if (ActiveCount != shownHousehold)
        {
            shownHousehold = ActiveCount;
            SimsHud.Instance?.ShowHousehold(new List<SimAgent>(Agents), "Your agents");
        }
    }

    int shownHousehold = -1;

    Occupant MoveIn(Guid id, string kindId, GameObject room, RealRoom real, bool active = true)
    {
        var kind = Kind(kindId);
        if (kind == null || simPrefab == null) return null;
        var occ = new Occupant { roomId = id, kind = kindId, room = room, active = active };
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
        if (active)
        {
            // Hired: their own colour, lit up.
            sim.Tint(sim.Profile.color);
            var light = new GameObject("Glow").AddComponent<Light>();
            light.transform.SetParent(go.transform, false);
            light.transform.localPosition = new Vector3(0f, 2.6f, 0f) / Mathf.Max(0.01f, simScale);
            light.type = LightType.Point;
            light.color = sim.Profile.color;
            light.intensity = 3.5f;
            light.range = 4f;
            light.shadows = LightShadows.None;
            occ.glow = light;
        }
        else
        {
            // Not hired: dark grey, no AI. They still go about their day.
            var p = sim.Profile;
            p.standby = true;
            p.subtitle = "Not hired yet: tap to hire";
            p.mood = "Standing by";
            p.moodReason = "Hire them to put them to work.";
            p.moodColor = new Color(0.55f, 0.58f, 0.63f);
            sim.Tint(StandbyGrey);
        }
        occ.sim = sim;
        PlaceInRoom(occ);

        occupants[id] = occ;
        ApplyObjects(occ);
        StartDay(occ);
        return occ;
    }

    // ---- Objects in the room ---------------------------------------------------------------------
    // What the agent's abilities live in. Bought (Buy mode, Household.HasObject): the telephone on
    // the desk, the Secretary's phone line. Included with the agent (the host lists them as placed
    // too): the filing cabinet against a wall for the Health Aide and HR, holding their reference
    // drawers; the easel for the Art Director. Tapping any of them opens its panel on the host
    // (object.open <object>:<agent>), so one object holds several functions.
    enum Spot { Desk, Wall }
    struct ObjectSpec { public string id; public GameObject prefab; public float scale; public Spot spot; public string placedNote; }

    IEnumerable<ObjectSpec> ObjectSpecs()
    {
        yield return new ObjectSpec { id = "telephone", prefab = phonePrefab, scale = phoneScale, spot = Spot.Desk, placedNote = "has a phone line. Tap the phone to set it up." };
        yield return new ObjectSpec { id = "filing-cabinet", prefab = cabinetPrefab, scale = cabinetScale, spot = Spot.Wall };
        yield return new ObjectSpec { id = "easel", prefab = easelPrefab, scale = easelScale, spot = Spot.Wall };
    }

    void ApplyObjects(Occupant occ)
    {
        if (occ?.sim == null) return;
        foreach (var spec in ObjectSpecs())
        {
            bool want = spec.prefab != null && Household.HasObject(spec.id, occ.kind);
            occ.objects.TryGetValue(spec.id, out var have);
            if (want && have == null)
            {
                var go = Instantiate(spec.prefab, transform);
                go.name = $"{spec.id}_{occ.kind}";
                go.transform.localScale = Vector3.one * spec.scale;
                EnsureTapCollider(go);
                if (spec.spot == Spot.Desk) go.transform.position = DeskSpot(occ);
                else PlaceAgainstWall(occ, go);
                var it = go.AddComponent<Interactable>();
                it.objectId = spec.id;
                it.slot = occ.kind;
                occ.objects[spec.id] = go;
                if (!string.IsNullOrEmpty(spec.placedNote))
                    SimsHud.Instance?.Notify($"{Label(spec.id)} placed", $"The {Kind(occ.kind)?.title ?? occ.kind} {spec.placedNote}", new Color(0.27f, 0.78f, 0.98f));
            }
            else if (!want && have != null)
            {
                Destroy(have);
                occ.objects.Remove(spec.id);
            }
        }
    }

    static bool IsRoomObject(string id) => id == "telephone" || id == "filing-cabinet" || id == "easel";

    static string Label(string id) => id == "filing-cabinet" ? "Filing cabinet" : id.Length > 0 ? char.ToUpper(id[0]) + id.Substring(1) : id;

    // A box collider around the object's meshes so a tap anywhere on it lands (set while it still
    // has no rotation, so the box lines up with the model).
    static void EnsureTapCollider(GameObject go)
    {
        if (go.GetComponentInChildren<Collider>() != null) return;
        var rs = go.GetComponentsInChildren<Renderer>();
        var box = go.AddComponent<BoxCollider>();
        if (rs.Length == 0) { box.size = Vector3.one; return; }
        var b = rs[0].bounds;
        foreach (var r in rs) b.Encapsulate(r.bounds);
        var s = go.transform.lossyScale;
        box.center = go.transform.InverseTransformPoint(b.center);
        box.size = new Vector3(b.size.x / Mathf.Max(0.001f, s.x), b.size.y / Mathf.Max(0.001f, s.y), b.size.z / Mathf.Max(0.001f, s.z));
    }

    // Wall furniture: against the room's far wall as the camera sees it (so it's in view and easy
    // to tap, never hidden behind the near wall), toward a corner, backed onto the wall and facing
    // into the room. A thin object (the whiteboard easel) turns so its flat side faces the room.
    // Agents don't stroll onto its tile.
    void PlaceAgainstWall(Occupant occ, GameObject go)
    {
        if (occ.tiles.Count == 0) { go.transform.position = occ.sim.transform.position + occ.sim.transform.forward; return; }
        var c = Centre(occ);
        var fwd = Camera.main != null ? Camera.main.transform.forward : Vector3.forward;
        fwd.y = 0f;
        // The far wall's direction: the world axis nearest the camera's view direction.
        var wall = Mathf.Abs(fwd.x) >= Mathf.Abs(fwd.z) ? new Vector3(Mathf.Sign(fwd.x), 0f, 0f) : new Vector3(0f, 0f, Mathf.Sign(fwd.z));
        var side = Vector3.Cross(Vector3.up, wall);
        int best = -1; float score = float.MinValue;
        for (int i = 0; i < occ.tiles.Count; i++)
        {
            if (occ.blocked.Contains(i)) continue;
            var d = occ.tiles[i] - c;
            float sc = Vector3.Dot(d, wall) * 3f + Mathf.Abs(Vector3.Dot(d, side)); // deepest row first, then out to a corner
            if (sc > score) { score = sc; best = i; }
        }
        if (best < 0) best = 0;
        occ.blocked.Add(best);
        var t = occ.tiles[best];
        var floor = new Vector3(t.x, t.y - 0.2f + 0.01f, t.z);

        // Face the room; if the model is thinner front-to-back sideways, turn it a quarter.
        go.transform.position = floor;
        go.transform.rotation = Quaternion.LookRotation(-wall, Vector3.up) * Quaternion.Euler(0f, wallObjectYaw, 0f);
        var b = Bounds(go);
        float across = Mathf.Abs(wall.x) > 0.5f ? b.size.z : b.size.x, depth = Mathf.Abs(wall.x) > 0.5f ? b.size.x : b.size.z;
        if (across < depth * 0.6f) { go.transform.rotation *= Quaternion.Euler(0f, 90f, 0f); b = Bounds(go); depth = Mathf.Abs(wall.x) > 0.5f ? b.size.x : b.size.z; }

        // Back it onto the wall. Walls stand on the tile's edge, 1 m out from its centre (tiles are
        // 2 m); the kit's walls have no colliders, so a raycast only shortens that when something
        // solid (other furniture) is closer.
        var from = floor + Vector3.up * 1f;
        float reach = 1f;
        foreach (var h in SortedHits(from, wall, reach))
        {
            if (h.collider.isTrigger || h.collider.transform.IsChildOf(go.transform)) continue;
            if (h.collider.GetComponentInParent<SimAgent>() != null || h.collider.GetComponentInParent<Interactable>() != null) continue;
            reach = h.distance;
            break;
        }
        float back = Mathf.Clamp(reach - depth * 0.5f - 0.04f, 0f, 0.95f);
        var offset = b.center - go.transform.position; offset.y = 0f;
        go.transform.position = floor + wall * back - Vector3.Project(offset, wall);
    }

    static RaycastHit[] SortedHits(Vector3 from, Vector3 dir, float dist)
    {
        var hits = Physics.RaycastAll(from, dir, dist);
        Array.Sort(hits, (x, y) => x.distance.CompareTo(y.distance));
        return hits;
    }

    static Bounds Bounds(GameObject go)
    {
        var rs = go.GetComponentsInChildren<Renderer>();
        if (rs.Length == 0) return new Bounds(go.transform.position, Vector3.one * 0.5f);
        var b = rs[0].bounds;
        foreach (var r in rs) b.Encapsulate(r.bounds);
        return b;
    }

    static Vector3 Centre(Occupant occ)
    {
        var c = Vector3.zero;
        foreach (var t in occ.tiles) c += t;
        return occ.tiles.Count > 0 ? c / occ.tiles.Count : c;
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
        if (occ.glanceTimer <= 0f) occ.glanceTimer = UnityEngine.Random.Range(20f, 60f); // the first look comes sooner
    }

    // ---- Weather glances --------------------------------------------------------------------------
    // Now and then an agent goes to look outside: to a window in its room if it has one (the kit's
    // window walls), otherwise to the outer edge of the room to look up at the sky, and says what
    // it sees ("72°F · Sunny", from Household.Weather). Paused with the clock; never mid-work.
    void Glance()
    {
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        foreach (var occ in occupants.Values)
        {
            if (occ.bubble != null && occ.bubble.gameObject.activeSelf)
            {
                occ.bubbleTimer -= Time.unscaledDeltaTime;
                if (occ.bubbleTimer <= 0f || (occ.sim != null && StageRunner.IsBusy(occ.sim))) occ.bubble.gameObject.SetActive(false);
                else if (Camera.main != null)
                {
                    // Readable from wherever the camera is, like the work-order tags (StageRunner).
                    var cam = Camera.main.transform;
                    var bt = occ.bubble.transform;
                    bt.rotation = Quaternion.LookRotation(bt.position - cam.position, cam.up);
                    float dist = Vector3.Distance(cam.position, bt.position);
                    bt.localScale = Vector3.one * Mathf.Clamp(dist / 21f, 0.5f, 4f) / Mathf.Max(0.01f, occ.sim.transform.lossyScale.y);
                }
            }
            if (dt <= 0f || occ.sim == null || !occ.sim.isActiveAndEnabled || occ.sim.Walking || occ.where != Where.Room) continue;
            if (SimSelection.Current == occ.sim || StageRunner.IsBusy(occ.sim)) continue;
            occ.glanceTimer -= dt;
            if (occ.glanceTimer > 0f) continue;
            occ.glanceTimer = UnityEngine.Random.Range(glanceEverySeconds.x, Mathf.Max(glanceEverySeconds.x, glanceEverySeconds.y));
            string line = Household.WeatherLine();
            if (string.IsNullOrEmpty(line)) continue; // no home set: nothing to look at

            occ.strollTimer = UnityEngine.Random.Range(10f, 18f); // stay at the window a while
            if (TryWindow(occ, out var stand, out var look))
            {
                var sim = occ.sim;
                sim.WalkPath(new[] { stand }, () => { sim.Face(look); sim.Play("Looking Around"); Say(occ, line); });
            }
            else
            {
                // No window: step to the room's edge and look up at the sky.
                var c = Centre(occ);
                int edge = -1; float far = -1f;
                for (int i = 0; i < occ.tiles.Count; i++)
                {
                    if (occ.blocked.Contains(i)) continue;
                    float d = (occ.tiles[i] - c).sqrMagnitude;
                    if (d > far) { far = d; edge = i; }
                }
                var sim = occ.sim;
                if (edge < 0) { sim.Play("Looking Around"); Say(occ, line); continue; }
                var spot = occ.tiles[edge];
                var outward = spot - c; outward.y = 0f;
                var sky = spot + (outward.sqrMagnitude > 0.01f ? outward.normalized : sim.transform.forward) * 3f;
                sim.WalkPath(new[] { spot }, () => { sim.Face(sky); sim.Play("Looking Around"); Say(occ, line); });
            }
        }
    }

    // A window in the room: any child whose name says Window (the kit names its window walls so).
    // Stand on the floor tile nearest to it and look at it.
    bool TryWindow(Occupant occ, out Vector3 stand, out Vector3 look)
    {
        stand = look = default;
        if (occ.room == null || occ.tiles.Count == 0) return false;
        Transform window = null; float near = float.MaxValue;
        var me = occ.sim.transform.position;
        foreach (var t in occ.room.GetComponentsInChildren<Transform>())
        {
            if (t.name.IndexOf("window", StringComparison.OrdinalIgnoreCase) < 0) continue;
            if (!t.gameObject.activeInHierarchy) continue;
            float d = (t.position - me).sqrMagnitude;
            if (d < near) { near = d; window = t; }
        }
        if (window == null) return false;
        var r = window.GetComponentInChildren<Renderer>();
        look = r != null ? r.bounds.center : window.position;
        int best = -1; float bd = float.MaxValue;
        for (int i = 0; i < occ.tiles.Count; i++)
        {
            if (occ.blocked.Contains(i)) continue;
            var f = occ.tiles[i] - look; f.y = 0f;
            if (f.sqrMagnitude < bd) { bd = f.sqrMagnitude; best = i; }
        }
        if (best < 0) return false;
        stand = occ.tiles[best];
        look.y = stand.y + 1.5f;
        return true;
    }

    void Say(Occupant occ, string text)
    {
        if (occ.sim == null || StageRunner.IsBusy(occ.sim)) return;
        if (occ.bubble == null)
        {
            var go = new GameObject("WeatherTag") { hideFlags = HideFlags.DontSave };
            go.transform.SetParent(occ.sim.transform, false);
            go.transform.localPosition = Vector3.up * (Mathf.Max(occ.sim.HeadTop, 1.8f) + 0.6f) / Mathf.Max(0.01f, occ.sim.transform.lossyScale.y);
            var tmp = go.AddComponent<TextMeshPro>();
            tmp.alignment = TextAlignmentOptions.Center;
            tmp.fontSize = 3f;
            tmp.fontStyle = FontStyles.Bold;
            tmp.outlineWidth = 0.25f;
            tmp.outlineColor = new Color32(10, 14, 24, 255);
            tmp.color = new Color(0.95f, 0.97f, 1f);
            tmp.rectTransform.sizeDelta = new Vector2(8f, 2f);
            tmp.textWrappingMode = TextWrappingModes.NoWrap;
            occ.bubble = tmp;
            TagBackdrop.Attach(tmp);
        }
        occ.bubble.text = text;
        occ.bubble.gameObject.SetActive(true);
        occ.bubbleTimer = 4.5f;
    }

    void Stroll()
    {
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        if (dt <= 0f) return;
        foreach (var occ in occupants.Values)
        {
            if (occ.sim == null || !occ.sim.isActiveAndEnabled || occ.sim.Walking || occ.tiles.Count < 2) continue;
            if (occ.where != Where.Room) continue;         // out in town (Routine)
            if (SimSelection.Current == occ.sim) continue; // stay put while you're looking at them
            if (StageRunner.IsBusy(occ.sim)) continue;     // working a work order: StageRunner moves them
            occ.strollTimer -= dt;
            if (occ.strollTimer > 0f) continue;
            occ.strollTimer = UnityEngine.Random.Range(8f, 16f);
            int pick = UnityEngine.Random.Range(0, occ.tiles.Count);
            if (occ.blocked.Contains(pick)) continue; // furniture stands there; try again next time
            occ.sim.WalkPath(new[] { occ.tiles[pick] });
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
            LeaveVenue(occ);
            if (SimSelection.Current == occ.sim) SimSelection.Clear();
            if (occ.sim != null) Destroy(occ.sim.gameObject);
            foreach (var o in occ.objects.Values) if (o != null) Destroy(o);
            occ.objects.Clear();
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
            // A room object (telephone, filing cabinet, easel): its panel on the host.
            var it = h.collider.GetComponentInParent<Interactable>();
            if (it != null && IsRoomObject(it.objectId))
            {
                HostBridge.Send("object.open", it.objectId + ":" + (string.IsNullOrEmpty(it.slot) ? "secretary" : it.slot));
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
            if (occupants.TryGetValue(bp.RoomID, out var occ) && occ.sim != null)
            {
                // Out in town: the menu still works (talk, work orders), and work calls them back.
                SimSelection.Select(occ.sim);
                SimsHud.Instance?.OpenPie(pos, occ.sim);
                return;
            }
            if (!assignments.ContainsKey(bp.RoomID) && !defaults.ContainsKey(bp.RoomID)) OfferMoveIn(pos, bp.RoomID);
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
        defaults.Clear();
        if (Household.HostRoomsFor(Household.MemberId) && !string.IsNullOrEmpty(Household.RoomsDefaults))
        {
            try
            {
                var d = JsonUtility.FromJson<AssignmentList>(Household.RoomsDefaults);
                foreach (var a in d.rooms) if (Guid.TryParse(a.roomId, out var g)) defaults[g] = a.kind;
            }
            catch (Exception e) { Debug.LogWarning($"[Rooms] Default rooms unreadable: {e.Message}"); }
        }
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
