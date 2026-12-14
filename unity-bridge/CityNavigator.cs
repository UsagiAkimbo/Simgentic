using System.Collections;
using System.Collections.Generic;
using System.Text;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.UI;

/// <summary>
/// Stage 1: moving around the city.
///
/// City mode: drag to orbit the Projects tower, scroll (or pinch) to zoom, tap a floor band to
/// select it. A card shows the project's name and counts with an "Enter floor" button.
/// Floor mode: the camera cuts (through a fade) to the FloorInterior, re-labelled and staffed for
/// the selected project. Tap an agent to select it (plumbob, Sims panel, pie menu); tap an
/// office object to see what it holds; the elevator or "← City" returns.
/// Commerce mode: the Commerce district street, orbit and zoom like the city; tap a coworker to
/// select it and open its pie menu.
///
/// UI is pure layout found by name under the HQ canvas (same pattern as UIOverlayController):
///   FloorCard  (Title, Meta, EnterButton)   FloorHud (Title, Meta, BackButton)   Fade (Image)
///   ObjectPanel (Title, Body, CloseButton): what a tapped office object holds.
/// The Sims HUD (SimsHud) owns everything else. Public methods are what BridgeReceiver and the
/// HUD call: SelectFloor, EnterFloor, ExitToCity, GoToTower, GoToCommerce, OpenObject.
/// </summary>
public class CityNavigator : MonoBehaviour
{
    [SerializeField] TowerFloors tower;
    [SerializeField] FloorInterior interior;
    [SerializeField] CommerceDistrict commerce;
    [SerializeField] ConstructionDistrict construction;
    [SerializeField] Camera cam;
    [SerializeField] RectTransform uiRoot;

    [Header("City orbit")]
    [SerializeField] Vector3 pivot = new Vector3(0f, 60f, 0f);
    [SerializeField] float yaw = 32f;
    [SerializeField] float pitch = -13f;
    [SerializeField] float distance = 180f;
    [SerializeField] float minDistance = 60f, maxDistance = 340f;
    [SerializeField] float minPitch = -25f, maxPitch = 55f;
    [SerializeField] float dragDegreesPerPixel = 0.25f;
    [SerializeField] float focusDistance = 115f;

    [Header("Commerce orbit")]
    [SerializeField] float commerceYaw = 0f;
    [SerializeField] float commercePitch = 22f;
    [SerializeField] float commerceDistance = 50f;
    [SerializeField] float commerceMinDistance = 22f, commerceMaxDistance = 170f;
    [SerializeField] float commerceMinPitch = 8f, commerceMaxPitch = 70f;
    [SerializeField] Vector2 commercePanX = new Vector2(105f, 290f);
    [SerializeField] Vector2 commercePanZ = new Vector2(-60f, -5f);

    [Header("Construction orbit")]
    [SerializeField] float constructionPitch = 32f;
    [SerializeField] float constructionDistance = 110f;
    [SerializeField] Vector2 constructionPanX = new Vector2(-270f, -80f);
    [SerializeField] Vector2 constructionPanZ = new Vector2(-70f, 70f);

    [Header("Transitions")]
    [SerializeField] float fadeSeconds = 0.35f;

    public enum Mode { City, Floor, Commerce, Construction }

    /// <summary>Set before loading the HQ scene to open on a district ("commerce", "construction") from another scene.</summary>
    public static string StartDistrict;
    public Mode Current { get; private set; } = Mode.City;
    public int SelectedFloor { get; private set; } = -1;

    GameObject card, hud, objectPanel;
    TMP_Text cardTitle, cardMeta, hudTitle, hudMeta, panelTitle, panelBody;
    Image fade;
    Vector3 pivotGoal; float distanceGoal;
    Vector2 pressPos, lastPos; bool pressing, dragged;
    float lastPinch = -1f;
    bool busy;
    readonly List<RaycastResult> uiHits = new List<RaycastResult>();

    // The tower orbit is kept while we are away in Commerce.
    struct Orbit { public Vector3 pivot; public float yaw, pitch, distance; }
    Orbit towerOrbit;
    SimAgent follow;   // Commerce: the camera keeps a focused Sim in view until you pan

    void Awake()
    {
        if (cam == null) cam = Camera.main;
        if (commerce == null) commerce = FindAnyObjectByType<CommerceDistrict>();
        if (construction == null) construction = FindAnyObjectByType<ConstructionDistrict>();
        pivotGoal = pivot; distanceGoal = distance;
        if (uiRoot != null)
        {
            card = Find("FloorCard"); hud = Find("FloorHud");
            cardTitle = Text(card, "Title"); cardMeta = Text(card, "Meta");
            hudTitle = Text(hud, "Title"); hudMeta = Text(hud, "Meta");
            Button(card, "EnterButton", () => EnterFloor(SelectedFloor));
            Button(hud, "BackButton", Back);
            objectPanel = Find("ObjectPanel");
            panelTitle = Text(objectPanel, "Title"); panelBody = Text(objectPanel, "Body");
            Button(objectPanel, "CloseButton", HidePanel);
            var f = Find("Fade"); fade = f != null ? f.GetComponent<Image>() : null;
        }
        if (card != null) card.SetActive(false);
        if (hud != null) hud.SetActive(false);
        if (objectPanel != null) objectPanel.SetActive(false);
        if (fade != null) { fade.color = new Color(0, 0, 0, 0); fade.raycastTarget = false; }
        if (tower != null) tower.FloorSelected += OnFloorSelected;
    }

    void OnDestroy() { if (tower != null) tower.FloorSelected -= OnFloorSelected; }

    System.Collections.IEnumerator Start()
    {
        if (string.IsNullOrEmpty(StartDistrict)) yield break;
        var district = StartDistrict;
        StartDistrict = null;
        yield return null; // let the manifest and the district settle first
        if (district == "commerce") GoToCommerce();
        else if (district == "construction") GoToConstruction();
    }

    static SimsHud Hud => SimsHud.Instance;

    // ---- Public API ---------------------------------------------------------------------------

    public void SelectFloor(int floor)
    {
        if (tower == null || tower.FindFloor(floor) == null) return;
        tower.SelectFloor(floor); // raises FloorSelected → OnFloorSelected
    }

    public void EnterFloor(int floor)
    {
        if (busy || tower == null) return;
        var f = tower.FindFloor(floor);
        if (f == null || interior == null) return;
        SimSelection.Clear();
        StartCoroutine(Transition(() =>
        {
            if (Current == Mode.City) SaveTowerOrbit();
            interior.Show(f);
            Current = Mode.Floor;
            var pose = interior.CameraPose != null ? interior.CameraPose : interior.transform;
            cam.transform.SetPositionAndRotation(pose.position, pose.rotation);
            if (card != null) card.SetActive(false);
            ShowHud(f.name, FloorInterior.Describe(f));
            Hud?.ShowHousehold(interior.Agents, "Agency");
        }));
    }

    public void ExitToCity()
    {
        if (busy || Current != Mode.Floor) return;
        GoToTower();
    }

    /// <summary>Back to the Projects tower from a floor or the Commerce district.</summary>
    public void GoToTower()
    {
        if (busy || Current == Mode.City) return;
        HidePanel();
        SimSelection.Clear();
        StartCoroutine(Transition(() =>
        {
            Current = Mode.City;
            if (hud != null) hud.SetActive(false);
            Hud?.ShowHousehold(null);
            if (card != null && SelectedFloor > 0) card.SetActive(true);
            RestoreTowerOrbit();
            ApplyOrbit(true);
        }));
    }

    public void GoToCommerce()
    {
        if (busy || Current == Mode.Commerce || commerce == null) return;
        HidePanel();
        SimSelection.Clear();
        StartCoroutine(Transition(() =>
        {
            if (Current == Mode.City) SaveTowerOrbit();
            Current = Mode.Commerce;
            follow = null;
            if (card != null) card.SetActive(false);
            pivot = pivotGoal = commerce.Pivot;
            yaw = commerceYaw; pitch = commercePitch;
            distance = distanceGoal = commerceDistance;
            ApplyOrbit(true);
            int n = commerce.Sims.Count;
            int venues = commerce.Venues != null ? commerce.Venues.Length : 0;
            ShowHud("Commerce district", $"{n} coworker{(n == 1 ? "" : "s")} · {venues} venues");
            var recent = new List<SimAgent>();
            foreach (var s in commerce.Sims) { recent.Add(s); if (recent.Count >= 6) break; }
            Hud?.ShowHousehold(recent, "Recent chats");
        }));
    }

    /// <summary>The Construction district: Claude Code's job sites and cranes (also where Build mode leads).</summary>
    public void GoToConstruction()
    {
        if (busy || Current == Mode.Construction || construction == null) return;
        HidePanel();
        SimSelection.Clear();
        StartCoroutine(Transition(() =>
        {
            if (Current == Mode.City) SaveTowerOrbit();
            Current = Mode.Construction;
            follow = null;
            if (card != null) card.SetActive(false);
            pivot = pivotGoal = construction.Pivot;
            yaw = 0f; pitch = constructionPitch;
            distance = distanceGoal = constructionDistance;
            ApplyOrbit(true);
            int crews = 0;
            var foremen = new List<SimAgent>();
            foreach (var s in construction.Sims)
            {
                if (s.Profile == null) continue;
                if (s.Profile.id.StartsWith("crew:")) crews++;
                else if (foremen.Count < 6) foremen.Add(s);
            }
            ShowHud("Construction site", $"Claude Code · {construction.SiteCount} job sites · {crews} crews · {construction.CraneCount} cranes");
            Hud?.ShowHousehold(foremen, "Foremen");
        }));
    }

    void Back()
    {
        if (Current != Mode.City) GoToTower();
    }

    void ShowHud(string title, string meta)
    {
        if (hud == null) return;
        hud.SetActive(true);
        if (hudTitle != null) hudTitle.text = title;
        if (hudMeta != null) hudMeta.text = meta;
    }

    void SaveTowerOrbit() => towerOrbit = new Orbit { pivot = pivotGoal, yaw = yaw, pitch = pitch, distance = distanceGoal };

    void RestoreTowerOrbit()
    {
        if (towerOrbit.distance <= 0f) return;
        pivot = pivotGoal = towerOrbit.pivot;
        yaw = towerOrbit.yaw; pitch = towerOrbit.pitch;
        distance = distanceGoal = towerOrbit.distance;
    }

    // ---- Selection ----------------------------------------------------------------------------

    void OnFloorSelected(TowerFloors.Floor f)
    {
        SelectedFloor = f.floor;
        if (card != null)
        {
            card.SetActive(Current == Mode.City);
            if (cardTitle != null) cardTitle.text = f.name;
            if (cardMeta != null) cardMeta.text = FloorInterior.Describe(f) + (string.IsNullOrEmpty(f.mood) ? "" : $" · Agency mood: {f.mood}");
        }
        if (Current != Mode.City) return;
        // Ease the orbit toward the floor's height.
        float y = tower.transform.position.y + tower.FloorTopY(f.floor) - tower.FloorHeight * 0.5f;
        pivotGoal = new Vector3(pivot.x, y, pivot.z);
        distanceGoal = Mathf.Min(distance, focusDistance);
    }

    // ---- Input & camera -----------------------------------------------------------------------

    void Update()
    {
        if (busy) return;
        if (Current == Mode.Floor) HandleFloorInput();
        else HandleOrbitInput();
        if ((Current == Mode.Commerce || Current == Mode.Construction) && follow != null)
            pivotGoal = ClampPan(follow.transform.position + Vector3.up * 2.5f);
        if (Current != Mode.Floor) ApplyOrbit(false);
    }

    void HandleOrbitInput()
    {
        bool shop = Current == Mode.Commerce || Current == Mode.Construction;
        float dMin = shop ? commerceMinDistance : minDistance, dMax = shop ? (Current == Mode.Construction ? 220f : commerceMaxDistance) : maxDistance;
        float pMin = shop ? commerceMinPitch : minPitch, pMax = shop ? commerceMaxPitch : maxPitch;

        var pointer = Pointer.current;
        // Pinch zoom (two touches).
        var ts = Touchscreen.current;
        if (ts != null && ts.touches.Count > 1 && ts.touches[0].isInProgress && ts.touches[1].isInProgress)
        {
            float d = Vector2.Distance(ts.touches[0].position.ReadValue(), ts.touches[1].position.ReadValue());
            if (lastPinch > 0f) distanceGoal = Mathf.Clamp(distanceGoal * (lastPinch / Mathf.Max(1f, d)), dMin, dMax);
            lastPinch = d; pressing = false; dragged = true;
            return;
        }
        lastPinch = -1f;

        var mouse = Mouse.current;
        if (mouse != null)
        {
            float scroll = mouse.scroll.ReadValue().y;
            if (Mathf.Abs(scroll) > 0.01f && !OverUI(mouse.position.ReadValue()))
                distanceGoal = Mathf.Clamp(distanceGoal * (scroll > 0 ? 0.9f : 1.1f), dMin, dMax);
        }

        if (shop) RotateStreet(mouse);

        if (pointer == null) return;
        Vector2 pos = pointer.position.ReadValue();
        if (pointer.press.wasPressedThisFrame)
        {
            if (OverUI(pos)) return;
            pressing = true; dragged = false; pressPos = lastPos = pos;
        }
        else if (pressing && pointer.press.isPressed)
        {
            Vector2 delta = pos - lastPos; lastPos = pos;
            if ((pos - pressPos).sqrMagnitude > 64f) dragged = true;
            if (dragged)
            {
                if (shop) Pan(delta);   // Sims-style: drag moves along the street
                else
                {
                    yaw += delta.x * dragDegreesPerPixel;
                    pitch = Mathf.Clamp(pitch + delta.y * dragDegreesPerPixel, pMin, pMax);
                }
            }
        }
        else if (pressing && pointer.press.wasReleasedThisFrame)
        {
            pressing = false;
            if (dragged) return;
            if (Current == Mode.Construction) ConstructionTap(pos);
            else if (shop) CommerceTap(pos);
            else TapAt(pos);
        }
    }

    void Pan(Vector2 delta)
    {
        var right = cam.transform.right; right.y = 0f; right.Normalize();
        var fwd = cam.transform.forward; fwd.y = 0f; fwd.Normalize();
        float k = distance * 0.0018f;
        follow = null;
        var p = pivotGoal - (right * delta.x + fwd * delta.y) * k;
        pivotGoal = pivot = ClampPan(p);
    }

    // Right-drag (mouse) or Q / E rotate around the street.
    void RotateStreet(Mouse mouse)
    {
        if (mouse != null && mouse.rightButton.isPressed)
        {
            var d = mouse.delta.ReadValue();
            yaw += d.x * dragDegreesPerPixel;
            pitch = Mathf.Clamp(pitch - d.y * dragDegreesPerPixel, commerceMinPitch, commerceMaxPitch);
        }
        var kb = Keyboard.current;
        if (kb != null)
        {
            if (kb.qKey.isPressed) yaw -= 70f * Time.unscaledDeltaTime;
            if (kb.eKey.isPressed) yaw += 70f * Time.unscaledDeltaTime;
        }
    }

    Vector3 ClampPan(Vector3 p)
    {
        bool site = Current == Mode.Construction;
        var px = site ? constructionPanX : commercePanX;
        var pz = site ? constructionPanZ : commercePanZ;
        p.x = Mathf.Clamp(p.x, px.x, px.y);
        p.z = Mathf.Clamp(p.z, pz.x, pz.y);
        return p;
    }

    void ConstructionTap(Vector2 screen)
    {
        if (Physics.Raycast(cam.ScreenPointToRay(screen), out var hit, 3000f))
        {
            var sim = hit.collider.GetComponentInParent<SimAgent>();
            var target = sim == null ? hit.collider.GetComponentInParent<ConstructionDistrict.Target>() : null;
            if ((sim != null || target != null) && construction != null) { HidePanel(); construction.Tapped(screen, sim, target); return; }
        }
        SimSelection.Clear();
        Hud?.HideSim();
        Hud?.ClosePie();
    }

    /// <summary>Glide the camera to a Sim (household portraits). Streets and sites; floors have a fixed camera.</summary>
    public void FocusOn(SimAgent sim)
    {
        if (sim == null || (Current != Mode.Commerce && Current != Mode.Construction)) return;
        follow = sim;
        distanceGoal = Mathf.Min(distanceGoal, 30f);
    }

    void CommerceTap(Vector2 screen)
    {
        if (Physics.Raycast(cam.ScreenPointToRay(screen), out var hit, 2000f))
        {
            var sim = hit.collider.GetComponentInParent<SimAgent>();
            if (sim != null) { PickSim(sim, screen); return; }
        }
        SimSelection.Clear();
        Hud?.ClosePie();
    }

    void PickSim(SimAgent sim, Vector2 screen)
    {
        HidePanel();
        SimSelection.Select(sim);
        Hud?.OpenPie(screen, sim);
    }

    // ---- Floor mode: tap agents and office objects ---------------------------------------------

    void HandleFloorInput()
    {
        var pointer = Pointer.current;
        if (pointer == null) return;
        Vector2 pos = pointer.position.ReadValue();
        if (pointer.press.wasPressedThisFrame)
        {
            pressing = !OverUI(pos);
            pressPos = pos;
        }
        else if (pressing && pointer.press.wasReleasedThisFrame)
        {
            pressing = false;
            if ((pos - pressPos).sqrMagnitude <= 64f) FloorTap(pos);
        }
    }

    void FloorTap(Vector2 screen)
    {
        if (Physics.Raycast(cam.ScreenPointToRay(screen), out var hit, 500f))
        {
            var sim = hit.collider.GetComponentInParent<SimAgent>();
            if (sim != null && sim.Profile != null) { PickSim(sim, screen); return; }
            var it = hit.collider.GetComponentInParent<Interactable>();
            if (it != null) { OpenObject(it); return; }
        }
        HidePanel();
        SimSelection.Clear();
        Hud?.ClosePie();
    }

    /// <summary>Show what an office object holds. The elevator returns to the city.</summary>
    public void OpenObject(Interactable it)
    {
        if (it == null) return;
        OpenObject(it.objectId, it.slot);
    }

    public void OpenObject(string objectId, string slot)
    {
        if (objectId == "elevator") { ExitToCity(); return; }
        // The meeting room is where the whole Agency gets a goal (components/MeetingRoomPanel).
        if (objectId == "meeting-room" && interior != null && interior.Current != null)
        {
            SimSelection.Clear();
            Hud?.ClosePie();
            HostBridge.Send("agency.meeting", interior.Current.floor.ToString());
            return;
        }
        var def = tower != null ? tower.FindObject(objectId) : null;
        var f = interior != null ? interior.Current : null;
        var seat = string.IsNullOrEmpty(slot) ? null : f?.SeatFor(slot);
        if (objectPanel == null) return;
        SimSelection.Clear();
        Hud?.ClosePie();
        objectPanel.SetActive(true);
        objectPanel.transform.SetAsLastSibling();
        if (panelTitle != null) panelTitle.text = (def?.label ?? objectId) + (seat != null ? $" · {seat.title}" : "");
        if (panelBody != null) panelBody.text = Body(objectId, def, f, seat);
    }

    public void HidePanel()
    {
        if (objectPanel != null) objectPanel.SetActive(false);
    }

    static string Body(string id, TowerFloors.ObjectDef def, TowerFloors.Floor f, TowerFloors.Seat seat)
    {
        var sb = new StringBuilder(def?.description ?? "");
        string skills = seat?.skills != null && seat.skills.Length > 0 ? string.Join(", ", seat.skills) : "none yet";
        switch (id)
        {
            case "nameplate":
                sb.Append($"\n\nRole: {seat?.title}\nSkills: {skills}");
                if (f != null && !string.IsNullOrEmpty(f.firm)) sb.Append($"\nFirm: {f.firm} · {f.firmType} · IRS {f.irsCode}");
                break;
            case "computer":
                sb.Append($"\n\nSkills: {skills}");
                break;
            case "inbox":
                sb.Append("\n\nNo briefs yet. Briefs arrive with the agent pipeline.");
                break;
            case "outbox":
                if (f != null) sb.Append($"\n\n{f.chats} past chat{(f.chats == 1 ? "" : "s")} filed for this project.");
                break;
            case "file-room":
                if (f != null) sb.Append($"\n\n{f.docs} knowledge doc{(f.docs == 1 ? "" : "s")} · {f.memoryFiles} memory file{(f.memoryFiles == 1 ? "" : "s")}");
                break;
            case "meeting-room":
                var reviewer = f?.SeatFor("reviewer");
                if (reviewer != null) sb.Append($"\n\nReviewer: {reviewer.title}");
                break;
        }
        return sb.ToString();
    }

    void TapAt(Vector2 screen)
    {
        var ray = cam.ScreenPointToRay(screen);
        if (Physics.Raycast(ray, out var hit, 5000f))
        {
            // A coworker visible from the tower view: jump into Commerce.
            if (hit.collider.GetComponentInParent<SimAgent>() != null) { GoToCommerce(); return; }
            if (tower != null)
            {
                int floor = tower.FloorAt(hit.point);
                if (floor > 0) { SelectFloor(floor); return; }
            }
        }
        // Tapping empty sky or ground clears the card.
        if (card != null) card.SetActive(false);
    }

    void ApplyOrbit(bool snap)
    {
        float k = snap ? 1f : 1f - Mathf.Exp(-6f * Time.unscaledDeltaTime);
        pivot = Vector3.Lerp(pivot, pivotGoal, k);
        distance = Mathf.Lerp(distance, distanceGoal, k);
        var rot = Quaternion.Euler(pitch, yaw, 0f);
        var pos = pivot + rot * Vector3.back * distance;
        cam.transform.SetPositionAndRotation(pos, Quaternion.LookRotation(pivot - pos, Vector3.up));
    }

    bool OverUI(Vector2 pos)
    {
        var es = EventSystem.current;
        if (es == null) return false;
        uiHits.Clear();
        es.RaycastAll(new PointerEventData(es) { position = pos }, uiHits);
        return uiHits.Count > 0;
    }

    IEnumerator Transition(System.Action midpoint)
    {
        busy = true;
        yield return Fade(0f, 1f);
        midpoint();
        yield return Fade(1f, 0f);
        busy = false;
    }

    IEnumerator Fade(float from, float to)
    {
        if (fade == null) yield break;
        fade.raycastTarget = true;
        for (float t = 0f; t < fadeSeconds; t += Time.unscaledDeltaTime)
        {
            fade.color = new Color(0, 0, 0, Mathf.Lerp(from, to, t / fadeSeconds));
            yield return null;
        }
        fade.color = new Color(0, 0, 0, to);
        fade.raycastTarget = to > 0.5f;
    }

    // ---- UI lookup --------------------------------------------------------------------------

    GameObject Find(string name)
    {
        var t = uiRoot.Find(name);
        if (t == null) Debug.LogWarning($"[City] UI '{name}' not found under {uiRoot.name}.");
        return t != null ? t.gameObject : null;
    }

    static TMP_Text Text(GameObject parent, string child)
    {
        if (parent == null) return null;
        var t = parent.transform.Find(child);
        return t != null ? t.GetComponent<TMP_Text>() : null;
    }

    static void Button(GameObject parent, string child, UnityEngine.Events.UnityAction onClick)
    {
        if (parent == null) return;
        var t = parent.transform.Find(child);
        var b = t != null ? t.GetComponent<Button>() : null;
        if (b != null) b.onClick.AddListener(onClick);
    }
}
