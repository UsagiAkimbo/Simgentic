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
public class FloorInterior : MonoBehaviour
{
    [SerializeField] TMP_Text signTitle;   // big project name on the back wall
    [SerializeField] TMP_Text signMeta;    // floor number and counts
    [SerializeField] Transform cameraPose; // where the camera sits when this floor is open

    public Transform CameraPose => cameraPose;
    public TowerFloors.Floor Current { get; private set; }

    public void Show(TowerFloors.Floor f)
    {
        Current = f;
        if (signTitle != null) signTitle.text = f != null ? f.name : "";
        if (signMeta != null) signMeta.text = f != null ? Describe(f) : "";
    }

    public static string Describe(TowerFloors.Floor f)
    {
        string Plural(int n, string one) => n == 1 ? $"1 {one}" : $"{n} {one}s";
        string since = !string.IsNullOrEmpty(f.createdAt) && f.createdAt.Length >= 10 ? f.createdAt.Substring(0, 10) : "";
        string status = f.active ? "" : " · empty";
        return $"Floor {f.floor} · since {since} · {Plural(f.docs, "doc")} · {Plural(f.memoryFiles, "memory file")} · {Plural(f.chats, "chat")}{status}";
    }
}
