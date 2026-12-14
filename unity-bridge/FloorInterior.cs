using System.Collections.Generic;
using TMPro;
using UnityEngine;

/// <summary>
/// Stage 1: one reusable office interior that stands in for whichever floor is open. The room
/// (SimpleOfficeInteriors, Sims-style cutaway) is built once by the HQ builder; entering a
/// floor only re-labels it. Step 2 will seat the floor's Agency at the desks.
///
/// Stations are named children so later systems can find them: Station_Desk_1..4,
/// Station_Whiteboard (premise check), Station_Review (meeting table), Station_Outbox
/// (printer), Station_Elevator.
/// </summary>
public class FloorInterior : MonoBehaviour, StageRunner.IStationProvider
{
    [SerializeField] TMP_Text signTitle;   // big project name on the back wall
    [SerializeField] TMP_Text signMeta;    // floor number and counts
    [SerializeField] Transform cameraPose; // where the camera sits when this floor is open

    [System.Serializable]
    public class SeatView
    {
        public string slot;          // lead, researcher, specialist, specialist2, reviewer, archivist
        public GameObject root;      // the agent figure + nameplate
        public TMP_Text nameplate;
        public Renderer body;        // tinted per slot
    }
    [SerializeField] SeatView[] seats;

    static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");
    MaterialPropertyBlock mpb;

    public Transform CameraPose => cameraPose;
    public TowerFloors.Floor Current { get; private set; }

    /// <summary>The seated agents of the open floor (the HUD's household strip).</summary>
    public List<SimAgent> Agents { get; } = new List<SimAgent>();
    TowerFloors tower;

    public void Show(TowerFloors.Floor f)
    {
        Current = f;
        if (signTitle != null) signTitle.text = f != null ? f.name : "";
        if (signMeta != null) signMeta.text = f != null ? Describe(f) : "";
        FillSeats(f);
    }

    // Seat the floor's Agency: each roster entry gets its station's agent and nameplate; a slot
    // with nobody assigned is hidden.
    void FillSeats(TowerFloors.Floor f)
    {
        Agents.Clear();
        if (seats == null) return;
        mpb ??= new MaterialPropertyBlock();
        if (tower == null) tower = FindAnyObjectByType<TowerFloors>();
        foreach (var s in seats)
        {
            var seat = f?.SeatFor(s.slot);
            if (s.root != null) s.root.SetActive(seat != null);
            if (seat == null) continue;
            if (s.nameplate != null) s.nameplate.text = seat.title;
            var sim = s.root != null ? s.root.GetComponent<SimAgent>() : null;
            if (sim != null)
            {
                sim.kind = SimAgent.Kind.Agent;
                sim.simId = $"{f.floor}:{seat.slot}";
                sim.Profile = SimProfile.ForAgent(f, seat, tower != null ? tower.Manifest : null);
                Agents.Add(sim);
            }
            if (s.body != null)
            {
                mpb.SetColor(BaseColorId, SlotColor(s.slot));
                s.body.SetPropertyBlock(mpb);
            }
        }
    }

    // Work-order and agent-life stations for the open floor's agents (StageRunner): the
    // whiteboard for premise checks and practice, the meeting table for review, meetings and
    // huddles, the printer (outbox) for finished work and rest. Building happens at their desk.
    public bool TryStation(SimAgent sim, string stage, out Vector3 point)
    {
        point = default;
        if (sim == null || !Agents.Contains(sim)) return false;
        string name;
        switch (stage)
        {
            case "premise": case "play": name = "Station_Whiteboard"; break;
            case "verify": case "meeting": case "huddle": name = "Station_Review"; break;
            case "done": case "sleep": name = "Station_Outbox"; break;
            default: return false; // their desk: StageRunner's home spot
        }
        var t = FindDeep(transform, name);
        if (t == null) return false;
        // Spread the team around the station so they don't stand inside each other.
        int i = Agents.IndexOf(sim);
        float angle = i * Mathf.PI * 2f / Mathf.Max(1, Agents.Count);
        point = t.position + new Vector3(Mathf.Cos(angle), 0f, Mathf.Sin(angle)) * 1.3f;
        point.y = sim.transform.position.y;
        return true;
    }

    static Transform FindDeep(Transform root, string name)
    {
        if (root.name == name) return root;
        foreach (Transform c in root) { var f = FindDeep(c, name); if (f != null) return f; }
        return null;
    }

    public static Color SlotColor(string slot)
    {
        switch (slot)
        {
            case "lead": return new Color(0.95f, 0.70f, 0.25f);       // amber
            case "researcher": return new Color(0.35f, 0.75f, 0.95f); // sky
            case "specialist": return new Color(0.45f, 0.85f, 0.45f); // green
            case "specialist2": return new Color(0.35f, 0.70f, 0.40f);
            case "reviewer": return new Color(0.90f, 0.40f, 0.45f);   // red
            case "archivist": return new Color(0.70f, 0.55f, 0.90f);  // violet
            default: return Color.gray;
        }
    }

    public static string Describe(TowerFloors.Floor f)
    {
        string Plural(int n, string one) => n == 1 ? $"1 {one}" : $"{n} {one}s";
        string since = !string.IsNullOrEmpty(f.createdAt) && f.createdAt.Length >= 10 ? f.createdAt.Substring(0, 10) : "";
        string status = f.active ? "" : " · empty";
        string firm = string.IsNullOrEmpty(f.firm) ? "" : $"{f.firm} · ";
        return $"{firm}Floor {f.floor} · since {since} · {Plural(f.docs, "doc")} · {Plural(f.memoryFiles, "memory file")} · {Plural(f.chats, "chat")}{status}";
    }
}
