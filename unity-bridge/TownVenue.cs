using System.Collections.Generic;
using TMPro;
using UnityEngine;

/// <summary>
/// A place in the town around the office (built by Tools/Simgentic/Rooms/Build Town), where agents
/// keep up their skills (AgentRoomsDirector.Routine):
///   apartment  Sleep: Energy        library  Study: Memory      gym  Practice: Practice
///   coffee     Huddle: Teamwork     park     a break, outdoors (agents stay visible on benches)
/// Indoor places are shells: an agent walks in through the door and stays out of sight, and the
/// sign over the place says who's inside.
/// </summary>
public class TownVenue : MonoBehaviour
{
    public string id;                       // apartment | library | gym | coffee | park
    public string title;                    // the sign: "Coffee Shop"
    public string doing;                    // what an agent is doing there: "studying"
    public string exit = "north";           // which office exit the way starts from
    public Vector3[] path = new Vector3[0]; // world points from just outside that exit to the door
    public Vector3 door;                    // where an agent goes in (or arrives, outdoors)
    public bool indoor = true;
    public Vector3[] seats = new Vector3[0];// outdoors: where agents sit or stand (benches)
    public Vector3 centre;                  // outdoors: what they look at (the fountain)
    public Vector2 staySeconds = new Vector2(60f, 150f);
    public TextMeshPro sign;

    readonly List<string> inside = new List<string>();
    readonly HashSet<int> takenSeats = new HashSet<int>();

    public IReadOnlyList<string> Inside => inside;

    public void Enter(string who) { if (!inside.Contains(who)) inside.Add(who); Refresh(); }
    public void Leave(string who) { inside.Remove(who); Refresh(); }

    /// <summary>A free seat (outdoors), or the door. Release it with FreeSeat.</summary>
    public int TakeSeat(out Vector3 at)
    {
        for (int tries = 0; tries < seats.Length * 2 && seats.Length > 0; tries++)
        {
            int i = Random.Range(0, seats.Length);
            if (takenSeats.Add(i)) { at = seats[i]; return i; }
        }
        at = door;
        return -1;
    }
    public void FreeSeat(int i) { if (i >= 0) takenSeats.Remove(i); }

    void Start() => Refresh();

    void Refresh()
    {
        if (sign == null) return;
        sign.text = inside.Count == 0 ? title
                  : inside.Count == 1 ? $"{title}\n<size=70%>{inside[0]} is {doing}</size>"
                  : $"{title}\n<size=70%>{inside.Count} agents {doing}</size>";
    }

    void LateUpdate()
    {
        // Signs face the camera, wherever it has been turned.
        var cam = Camera.main;
        if (sign == null || cam == null) return;
        sign.transform.rotation = Quaternion.LookRotation(sign.transform.position - cam.transform.position, cam.transform.up);
    }
}
