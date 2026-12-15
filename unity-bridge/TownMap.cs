using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// The town around the office: its places (TownVenue) and the ways in and out of the office.
/// Agents leave their room by its door, follow the office's corridor to the north exit (the
/// front path) or the south exit, then the place's own path. Office numbers are world metres
/// and match the default rooms' layout (templates/rooms): a corridor row across the middle and
/// a spine down the gap between the back rooms.
/// </summary>
public class TownMap : MonoBehaviour
{
    public static TownMap Instance { get; private set; }

    public float corridorZ = 28f;   // the corridor between the front and back rooms
    public float spineX = 10f;      // the gap between the back rooms, down to the south exit
    public float northX = 11f;      // the front door's path
    public float northOutZ = 48f;   // the front lawn, outside the north exit
    public float southInZ = -6f;    // inside the office, along the back wall
    public float southX = 18.5f;    // the back door
    public float southOutZ = -15f;  // the back lane, outside the south exit
    public float outdoorY = 0.15f;  // ground height outside, when no collider says otherwise
    public float indoorY = 0.35f;   // the office floor

    TownVenue[] venues;

    void Awake()
    {
        Instance = this;
        venues = GetComponentsInChildren<TownVenue>(true);
    }

    void OnDestroy() { if (Instance == this) Instance = null; }

    public TownVenue Venue(string id)
    {
        foreach (var v in venues) if (v != null && v.id == id) return v;
        return null;
    }

    public IEnumerable<TownVenue> Venues => venues;

    /// <summary>From outside a room's door to just outside the chosen exit.</summary>
    public List<Vector3> RoomToExit(Vector3 doorOut, string exit)
    {
        var p = new List<Vector3> { At(doorOut.x, corridorZ, indoorY) };
        if (exit == "south")
        {
            p.Add(At(spineX, corridorZ, indoorY));
            p.Add(At(spineX, southInZ, indoorY));
            p.Add(At(southX, southInZ, indoorY));
            p.Add(At(southX, southOutZ, outdoorY));
        }
        else
        {
            p.Add(At(northX, corridorZ, indoorY));
            p.Add(At(northX, northOutZ, outdoorY));
        }
        return p;
    }

    /// <summary>A point at ground height: the highest floor or ground collider under it, if any.</summary>
    public Vector3 At(float x, float z, float fallbackY)
    {
        var hits = Physics.RaycastAll(new Vector3(x, 6f, z), Vector3.down, 8f);
        float best = float.NegativeInfinity;
        foreach (var h in hits)
        {
            if (h.collider.isTrigger || h.point.y > 1.2f) continue;
            if (h.collider.GetComponentInParent<SimAgent>() != null) continue;
            if (h.point.y > best) best = h.point.y;
        }
        return new Vector3(x, float.IsNegativeInfinity(best) ? fallbackY : best + 0.02f, z);
    }
}
