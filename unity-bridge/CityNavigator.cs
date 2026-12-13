using System.Collections;
using System.Collections.Generic;
using System.Text;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.UI;

/// <summary>
/// Stage 1: moving between the city and a floor.
///
/// City mode: drag to orbit the Projects tower, scroll (or pinch) to zoom, tap a floor band to
/// select it. A card shows the project's name and counts with an "Enter floor" button.
/// Floor mode: the camera cuts (through a fade) to the FloorInterior, re-labelled for the
/// selected project; "← City" returns.
///
/// UI is pure layout found by name under the HQ canvas (same pattern as UIOverlayController):
///   FloorCard  (Title, Meta, EnterButton)   FloorHud (Title, Meta, BackButton)   Fade (Image)
///   ObjectPanel (Title, Body, CloseButton): what a tapped office object holds (floor mode).
/// In floor mode a tap on an Interactable opens the ObjectPanel; the elevator goes back to the city.
/// Public methods (SelectFloor, EnterFloor, ExitToCity) are what BridgeReceiver will call.
/// </summary>
public class CityNavigator : MonoBehaviour
{
    [SerializeField] TowerFloors tower;
    [SerializeField] FloorInterior interior;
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

    [Header("Transitions")]
    [SerializeField] float fadeSeconds = 0.35f;

    public enum Mode { City, Floor }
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

    void Awake()
    {
        if (cam == null) cam = Camera.main;
        pivotGoal = pivot; distanceGoal = distance;
        if (uiRoot != null)
        {
            card = Find("FloorCard"); hud = Find("FloorHud");
            cardTitle = Text(card, "Title"); cardMeta = Text(card, "Meta");
            hudTitle = Text(hud, "Title"); hudMeta = Text(hud, "Meta");
            Button(card, "EnterButton", () => EnterFloor(SelectedFloor));
            Button(hud, "BackButton", ExitToCity);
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
        StartCoroutine(Transition(() =>
        {
            interior.Show(f);
            Current = Mode.Floor;
            var pose = interior.CameraPose != null ? interior.CameraPose : interior.transform;
            cam.transform.SetPositionAndRotation(pose.position, pose.rotation);
            if (card != null) card.SetActive(false);
            if (hud != null)
            {
                hud.SetActive(true);
                if (hudTitle != null) hudTitle.text = f.name;
                if (hudMeta != null) hudMeta.text = FloorInterior.Describe(f);
            }
        }));
    }

    public void ExitToCity()
    {
        if (busy || Current != Mode.Floor) return;
        HidePanel();
        StartCoroutine(Transition(() =>
        {
            Current = Mode.City;
            if (hud != null) hud.SetActive(false);
            if (card != null && SelectedFloor > 0) card.SetActive(true);
            ApplyOrbit(true);
        }));
    }

    // ---- Selection ----------------------------------------------------------------------------

    void OnFloorSelected(TowerFloors.Floor f)
    {
        SelectedFloor = f.floor;
        if (card != null)
        {
            card.SetActive(Current == Mode.City);
            if (cardTitle != null) cardTitle.text = f.name;
            if (cardMeta != null) cardMeta.text = FloorInterior.Describe(f);
        }
        // Ease the orbit toward the floor's height.
        float y = tower.transform.position.y + tower.FloorTopY(f.floor) - tower.FloorHeight * 0.5f;
        pivotGoal = new Vector3(pivot.x, y, pivot.z);
        distanceGoal = Mathf.Min(distance, focusDistance);
    }

    // ---- Input & camera -----------------------------------------------------------------------

    void Update()
    {
        if (Current == Mode.City && !busy) HandleCityInput();
        else if (Current == Mode.Floor && !busy) HandleFloorInput();
        if (Current == Mode.City) ApplyOrbit(false);
    }

    void HandleCityInput()
    {
        var pointer = Pointer.current;
        // Pinch zoom (two touches).
        var ts = Touchscreen.current;
        if (ts != null && ts.touches.Count > 1 && ts.touches[0].isInProgress && ts.touches[1].isInProgress)
        {
            float d = Vector2.Distance(ts.touches[0].position.ReadValue(), ts.touches[1].position.ReadValue());
            if (lastPinch > 0f) distanceGoal = Mathf.Clamp(distanceGoal * (lastPinch / Mathf.Max(1f, d)), minDistance, maxDistance);
            lastPinch = d; pressing = false; dragged = true;
            return;
        }
        lastPinch = -1f;

        var mouse = Mouse.current;
        if (mouse != null)
        {
            float scroll = mouse.scroll.ReadValue().y;
            if (Mathf.Abs(scroll) > 0.01f)
                distanceGoal = Mathf.Clamp(distanceGoal * (scroll > 0 ? 0.9f : 1.1f), minDistance, maxDistance);
        }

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
                yaw += delta.x * dragDegreesPerPixel;
                pitch = Mathf.Clamp(pitch + delta.y * dragDegreesPerPixel, minPitch, maxPitch);
            }
        }
        else if (pressing && pointer.press.wasReleasedThisFrame)
        {
            pressing = false;
            if (!dragged) TapAt(pos);
        }
    }

    // ---- Floor mode: tap office objects --------------------------------------------------------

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
            var it = hit.collider.GetComponentInParent<Interactable>();
            if (it != null) { OpenObject(it); return; }
        }
        HidePanel();
    }

    /// <summary>Show what an office object holds. The elevator returns to the city.</summary>
    public void OpenObject(Interactable it)
    {
        if (it == null) return;
        if (it.objectId == "elevator") { ExitToCity(); return; }
        var def = tower != null ? tower.FindObject(it.objectId) : null;
        var f = interior != null ? interior.Current : null;
        var seat = string.IsNullOrEmpty(it.slot) ? null : f?.SeatFor(it.slot);
        if (objectPanel == null) return;
        objectPanel.SetActive(true);
        if (panelTitle != null) panelTitle.text = (def?.label ?? it.objectId) + (seat != null ? $" · {seat.title}" : "");
        if (panelBody != null) panelBody.text = Body(it.objectId, def, f, seat);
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
        if (Physics.Raycast(ray, out var hit, 5000f) && tower != null)
        {
            int floor = tower.FloorAt(hit.point);
            if (floor > 0) { SelectFloor(floor); return; }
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
