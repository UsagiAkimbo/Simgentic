using System;
using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// The agents' day around town (TownMap, TownVenue): they go out of their rooms to keep up their
/// skills and come back, hired or not.
///
///   Night (about 10 pm to 7 am, by your clock)  home at the Apartment, asleep.
///   Day   now and then they head out. A hired agent goes where its lowest need points (the host
///         pushes needs, AgentLife): Energy → a break in the Park (or home if exhausted),
///         Memory → the Library, Practice → the Gym, Teamwork → the Coffee Shop. Unhired agents
///         and hired ones that are fine pick by mood: the Park and the Coffee Shop most.
///
/// When a hired agent arrives at the Apartment, Library, Gym or Coffee Shop, the host hears about
/// it (life.visit) and runs that place's activity if the agent actually needs it (lib/growth:
/// sleep is free; studying, practice and huddles use the daily growth budget). Grey agents never
/// trigger anything: their day is just for show. Work always wins: an agent given a work order
/// comes straight back to its room.
///
/// Agents meet: two at the Park chat for a while, and now and then one drops by a neighbour's
/// door to catch up.
/// </summary>
public partial class AgentRoomsDirector
{
    const float RoomStayMin = 70f, RoomStayMax = 200f; // seconds in the room between outings (at Play speed)
    static readonly string[] Leisure = { "park", "park", "coffee", "coffee", "library", "gym" };

    void StartDay(Occupant occ)
    {
        occ.bedtime = 22 * 60 + UnityEngine.Random.Range(0, 50);
        occ.wakeup = 7 * 60 + UnityEngine.Random.Range(0, 50);
        occ.routineTimer = UnityEngine.Random.Range(20f, RoomStayMin);
        // Opened at night: they're already home asleep.
        if (Asleep(occ) && TownMap.Instance != null)
        {
            var home = TownMap.Instance.Venue("apartment");
            if (home != null) { ArriveAt(occ, home, silent: true); occ.sim.transform.position = home.door; }
        }
    }

    static int Minutes() { if (SimsHud.DemoEdition) return 14 * 60; var now = DateTime.Now; return now.Hour * 60 + now.Minute; }
    static bool Asleep(Occupant occ) { int m = Minutes(); return m >= occ.bedtime || m < occ.wakeup; }

    void Routine()
    {
        var town = TownMap.Instance;
        if (town == null) return;
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        if (dt <= 0f) return;
        foreach (var occ in occupants.Values)
        {
            var sim = occ.sim;
            if (sim == null || !sim.gameObject.activeSelf) continue;
            bool busy = StageRunner.IsBusy(sim);
            if (busy && occ.where != Where.Room) { BackToWork(occ); continue; }
            switch (occ.where)
            {
                case Where.Room:
                {
                    if (busy || sim.Walking || SimSelection.Current == sim) break;
                    occ.routineTimer -= dt;
                    if (occ.routineTimer > 0f) break;
                    occ.routineTimer = UnityEngine.Random.Range(RoomStayMin, RoomStayMax);
                    if (Asleep(occ)) { GoTo(occ, town.Venue("apartment")); break; }
                    float roll = UnityEngine.Random.value;
                    if (roll < 0.15f && VisitNeighbour(occ)) break;
                    if (roll < 0.65f) GoTo(occ, town.Venue(PickVenue(occ)));
                    break;
                }
                case Where.Venue:
                {
                    occ.routineTimer -= dt;
                    bool home = occ.venue != null && occ.venue.id == "apartment";
                    if (home ? (!Asleep(occ) && occ.routineTimer <= 0f) : occ.routineTimer <= 0f) GoBack(occ);
                    break;
                }
                case Where.Out: break; // walking; arrival moves them on
            }
        }
    }

    // ---- Where to go ------------------------------------------------------------------------------

    string PickVenue(Occupant occ)
    {
        if (occ.active && AgentLife.TryNeeds("kind:" + occ.kind, out var n))
        {
            float low = 1f; string pick = null;
            void Consider(float v, string venue) { if (v >= 0f && v < 0.55f && v < low) { low = v; pick = venue; } }
            Consider(n.memory, "library");
            Consider(n.practice, "gym");
            Consider(n.teamwork, "coffee");
            Consider(n.energy, n.energy < 0.25f ? "apartment" : "park");
            if (pick != null) return pick;
        }
        return Leisure[UnityEngine.Random.Range(0, Leisure.Length)];
    }

    // ---- Going out and coming back --------------------------------------------------------------

    /// <summary>Just outside the room's door (the kit's door: from the floor tile inside to the one outside).</summary>
    Vector3 DoorOutside(Occupant occ, out Vector3 inside)
    {
        inside = occ.sim.transform.position;
        var bp = occ.room != null ? occ.room.GetComponent<RoomBuildingStarterKit.BuildSystem.BluePrint>() : null;
        var doors = bp?.BluePrintDoorFurnitureEntities;
        if (doors != null)
        {
            foreach (var d in doors)
            {
                var a = TileCentre(d?.InRoomFloorEntity?.FloorTransform);
                var b = TileCentre(d?.OutRoomFloorEntity?.FloorTransform);
                if (a.HasValue && b.HasValue) { inside = a.Value; return b.Value; }
            }
        }
        // No door found: the room's tile nearest the corridor.
        float best = float.MaxValue; var pick = inside;
        float cz = TownMap.Instance != null ? TownMap.Instance.corridorZ : inside.z;
        foreach (var t in occ.tiles) { float d = Mathf.Abs(t.z - cz); if (d < best) { best = d; pick = t; } }
        inside = pick;
        return new Vector3(pick.x, pick.y, cz);
    }

    static Vector3? TileCentre(Transform t)
    {
        if (t == null) return null;
        var r = t.GetComponentInChildren<Renderer>();
        Vector3 c = r != null && r.bounds.size.sqrMagnitude > 0.01f ? r.bounds.center : t.position + new Vector3(1f, 0f, 1f);
        float y = (r != null ? r.bounds.max.y : t.position.y) + 0.2f;
        return new Vector3(c.x, y, c.z);
    }

    void GoTo(Occupant occ, TownVenue venue)
    {
        var town = TownMap.Instance;
        if (venue == null || town == null || occ.sim == null) return;
        var outside = DoorOutside(occ, out var inside);
        var path = new List<Vector3> { inside, outside };
        path.AddRange(town.RoomToExit(outside, venue.exit));
        path.AddRange(venue.path);
        Vector3 end = venue.door;
        if (!venue.indoor) occ.seat = venue.TakeSeat(out end);
        path.Add(end);
        occ.where = Where.Out;
        occ.venue = venue;
        Say(occ, venue.id == "apartment" ? "Heading home" : $"Off to the {venue.title}");
        var sim = occ.sim;
        sim.WalkPath(path, () => ArriveAt(occ, venue), followHeights: true);
    }

    void ArriveAt(Occupant occ, TownVenue venue, bool silent = false)
    {
        occ.where = Where.Venue;
        occ.venue = venue;
        occ.routineTimer = venue.id == "apartment" ? UnityEngine.Random.Range(30f, 90f) : UnityEngine.Random.Range(venue.staySeconds.x, venue.staySeconds.y);
        venue.Enter(occ.sim.Profile?.name ?? occ.kind);
        if (venue.indoor) Hide(occ, true);
        else
        {
            occ.sim.Face(venue.centre);
            occ.sim.Play("Weight Shift");
            ChatWithSomeoneHere(occ, venue);
        }
        if (silent || !occ.active) return;
        // Hired: the host runs this place's skill activity if the agent needs it.
        string partner = "";
        if (venue.id == "coffee")
            foreach (var o in occupants.Values)
                if (o != occ && o.active && o.where == Where.Venue && o.venue == venue) { partner = "kind:" + o.kind; break; }
        HostBridge.Send("life.visit", JsonUtility.ToJson(new VisitMsg { agentId = "kind:" + occ.kind, venue = venue.id, partner = partner }));
    }

    [Serializable] class VisitMsg { public string agentId, venue, partner; }

    void GoBack(Occupant occ)
    {
        var town = TownMap.Instance;
        var venue = occ.venue;
        if (town == null || venue == null || occ.sim == null) { BackToWork(occ); return; }
        LeaveVenue(occ);
        occ.sim.transform.position = venue.door;
        var outside = DoorOutside(occ, out var inside);
        var path = new List<Vector3>();
        for (int i = venue.path.Length - 1; i >= 0; i--) path.Add(venue.path[i]);
        var toExit = town.RoomToExit(outside, venue.exit);
        for (int i = toExit.Count - 1; i >= 0; i--) path.Add(toExit[i]);
        path.Add(outside);
        path.Add(inside);
        occ.where = Where.Out;
        occ.venue = null;
        var sim = occ.sim;
        sim.WalkPath(path, () =>
        {
            occ.where = Where.Room;
            occ.routineTimer = UnityEngine.Random.Range(RoomStayMin, RoomStayMax);
            occ.strollTimer = UnityEngine.Random.Range(2f, 6f);
        }, followHeights: true);
    }

    /// <summary>Work came in (or they were moved out): back in the room right away.</summary>
    void BackToWork(Occupant occ)
    {
        LeaveVenue(occ);
        occ.sim.StopWalking();
        occ.where = Where.Room;
        occ.venue = null;
        PlaceInRoom(occ);
        occ.routineTimer = UnityEngine.Random.Range(RoomStayMin, RoomStayMax);
    }

    void LeaveVenue(Occupant occ)
    {
        if (occ.venue != null && occ.where == Where.Venue)
        {
            occ.venue.Leave(occ.sim != null ? occ.sim.Profile?.name ?? occ.kind : occ.kind);
            occ.venue.FreeSeat(occ.seat);
        }
        occ.seat = -1;
        Hide(occ, false);
    }

    /// <summary>Inside a building: out of sight (and out of reach of taps on the world).</summary>
    void Hide(Occupant occ, bool hide)
    {
        if (occ.sim == null || occ.hidden == hide) return;
        occ.hidden = hide;
        foreach (var r in occ.sim.GetComponentsInChildren<Renderer>(true)) r.enabled = !hide;
        foreach (var c in occ.sim.GetComponentsInChildren<Collider>(true)) c.enabled = !hide;
        if (occ.glow != null) occ.glow.enabled = !hide;
        if (hide && occ.bubble != null) occ.bubble.gameObject.SetActive(false);
    }

    // ---- Meeting each other ---------------------------------------------------------------------

    void ChatWithSomeoneHere(Occupant occ, TownVenue venue)
    {
        foreach (var o in occupants.Values)
        {
            if (o == occ || o.sim == null || o.where != Where.Venue || o.venue != venue || o.sim.Walking) continue;
            if ((o.sim.transform.position - occ.sim.transform.position).sqrMagnitude > 64f) continue;
            if (UnityEngine.Random.value > 0.7f) return;
            occ.sim.Face(o.sim.transform.position);
            o.sim.Face(occ.sim.transform.position);
            occ.sim.Play("Talking");
            o.sim.Play("Talking");
            Say(occ, $"Chatting with the {o.sim.Profile?.name ?? "neighbour"}");
            return;
        }
    }

    /// <summary>Drop by a neighbour who's in their room, chat at their door, then go home.</summary>
    bool VisitNeighbour(Occupant occ)
    {
        var options = new List<Occupant>();
        foreach (var o in occupants.Values)
            if (o != occ && o.sim != null && o.where == Where.Room && !o.sim.Walking && !StageRunner.IsBusy(o.sim) && o.sim.gameObject.activeSelf)
                options.Add(o);
        if (options.Count == 0 || TownMap.Instance == null) return false;
        var friend = options[UnityEngine.Random.Range(0, options.Count)];
        var myDoor = DoorOutside(occ, out var myInside);
        var theirDoor = DoorOutside(friend, out _);
        var town = TownMap.Instance;
        float cz = town.corridorZ;
        var there = new List<Vector3> { myInside, myDoor, town.At(myDoor.x, cz, town.indoorY), town.At(theirDoor.x, cz, town.indoorY), theirDoor };
        occ.where = Where.Out;
        occ.venue = null;
        var sim = occ.sim;
        sim.WalkPath(there, () =>
        {
            if (friend.sim == null) { WalkHome(); return; }
            friend.sim.WalkPath(new[] { Vector3.Lerp(friend.sim.transform.position, theirDoor, 0.6f) }, () =>
            {
                if (friend.sim == null || sim == null) return;
                friend.sim.Face(sim.transform.position);
                friend.sim.Play("Talking");
            });
            sim.Face(friend.sim.transform.position);
            sim.Play("Talking");
            Say(occ, $"Catching up with the {friend.sim.Profile?.name ?? "neighbour"}");
            StartCoroutine(After(UnityEngine.Random.Range(6f, 12f), WalkHome));
        }, followHeights: true);
        return true;

        void WalkHome()
        {
            if (sim == null || occ.where != Where.Out || occ.venue != null) return; // called back to work meanwhile
            var back = new List<Vector3> { town.At(theirDoor.x, cz, town.indoorY), town.At(myDoor.x, cz, town.indoorY), myDoor, myInside };
            sim.WalkPath(back, () => { occ.where = Where.Room; occ.strollTimer = UnityEngine.Random.Range(2f, 6f); }, followHeights: true);
        }
    }

    static System.Collections.IEnumerator After(float seconds, Action then)
    {
        float t = 0f;
        while (t < seconds) { t += Time.deltaTime * SimAgent.WorldSpeed; yield return null; }
        then?.Invoke();
    }
}
