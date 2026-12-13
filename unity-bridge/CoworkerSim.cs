using UnityEngine;

/// <summary>
/// A coworker Sim's free will in the Commerce district. Every few seconds (scaled by the world
/// speed) it decides, from its traits' drive: wander to another venue (roam), strike up a
/// conversation with a regular nearby (social), shuffle to a new spot, or play one of its idle
/// animations. Outgoing, curious Sims roam and chat; loners and bookworms keep to themselves.
/// </summary>
[RequireComponent(typeof(SimAgent))]
public class CoworkerSim : MonoBehaviour
{
    public struct DriveData { public float roam, social, pace; public string[] idles; }

    CommerceDistrict district;
    CommerceDistrict.VenueAnchor home, at;
    DriveData drive;
    SimAgent sim;
    float timer;
    float busyUntil;       // chatting or reacting: in world-time seconds
    float worldTime;

    public bool Busy => worldTime < busyUntil || (sim != null && sim.Walking);
    public CommerceDistrict.VenueAnchor At => at;

    public void Setup(CommerceDistrict d, CommerceDistrict.VenueAnchor venue, DriveData dd)
    {
        district = d; home = at = venue; drive = dd;
        sim = GetComponent<SimAgent>();
        sim.cycleIdles = false;
        sim.SetPace(dd.pace);
        timer = Random.Range(1f, 7f);
    }

    void Update()
    {
        if (sim == null || district == null) return;
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        if (dt <= 0f) return;
        worldTime += dt;
        if (Busy) return;
        timer -= dt;
        if (timer > 0f) return;
        timer = Random.Range(5f, 11f);
        Decide();
    }

    void Decide()
    {
        float r = Random.value;
        float roam = drive.roam * 0.35f;
        float social = drive.social * 0.45f;

        if (r < roam)
        {
            // Regulars drift home more often than they explore.
            var next = at != home && Random.value < 0.6f ? home : district.RandomVenue(at);
            GoTo(next);
            return;
        }
        if (r < roam + social && TryChat()) return;
        if (r < roam + social + 0.15f)
        {
            var spot = district.SpotAt(at);
            sim.WalkPath(new[] { spot });
            return;
        }
        sim.Play(drive.idles[Random.Range(0, drive.idles.Length)]);
    }

    void GoTo(CommerceDistrict.VenueAnchor v)
    {
        if (v == null) return;
        var spot = district.SpotAt(v);
        at = v;
        sim.WalkPath(district.Route(transform.position, v, spot), () => sim.Play(drive.idles[0]));
    }

    bool TryChat()
    {
        CoworkerSim best = null; float bestD = 7f * 7f;
        foreach (var other in district.Sims)
        {
            if (other == null || other == sim) continue;
            var cs = other.GetComponent<CoworkerSim>();
            if (cs == null || cs.Busy || cs.at != at) continue;
            float d = (other.transform.position - transform.position).sqrMagnitude;
            if (d < bestD) { best = cs; bestD = d; }
        }
        if (best == null) return false;
        float seconds = Random.Range(5f, 9f);
        BeginChat(best, seconds);
        best.BeginChat(this, seconds);
        return true;
    }

    public void BeginChat(CoworkerSim with, float seconds)
    {
        sim.StopWalking();
        sim.Face(with.transform.position);
        sim.Play(Random.value < 0.75f ? "Talking" : "Looking Around");
        busyUntil = worldTime + seconds;
    }

    /// <summary>Play a reaction (from the pie menu), facing the camera if given.</summary>
    public void React(string anim, float seconds, Vector3? face = null)
    {
        sim.StopWalking();
        if (face.HasValue) sim.Face(face.Value);
        sim.Play(anim, 0.15f);
        busyUntil = worldTime + seconds;
        timer = seconds + 1f;
    }
}
