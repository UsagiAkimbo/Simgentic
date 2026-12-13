using System;
using System.Collections.Generic;
using TMPro;
using UnityEngine;

/// <summary>
/// Stage 1: the Commerce district. Every regular conversation (a chat outside any Project) is a
/// coworker Sim who hangs out at the venue that fits its topic (scripts/classify-coworkers.mjs,
/// scripts/plan-sims.mjs). The street is built by the HQ builder: venues along a two-lane road,
/// each with a door point on the sidewalk and a sign, and a fountain plaza at the east end.
///
/// Sims walk only along the two sidewalk lanes (and across at a venue), so no NavMesh is needed.
/// Everything spawned here is DontSave, like the tower bands: no chat titles reach a .unity file.
/// </summary>
public class CommerceDistrict : MonoBehaviour
{
    [Serializable]
    public class VenueAnchor
    {
        public string id;
        public Transform door;          // on the sidewalk in front of the entrance
        public float halfWidth = 5f;    // along the street
        public TMP_Text sign;
        public TMP_Text signMeta;
        public bool plaza;
        [NonSerialized] public TowerFloors.VenueDef def;
        [NonSerialized] public bool north;
    }

    [SerializeField] TowerFloors tower;
    [SerializeField] VenueAnchor[] venues;
    [SerializeField] float northLaneZ = -20f;
    [SerializeField] float southLaneZ = -40f;
    [SerializeField] float laneMinX = 112f, laneMaxX = 214f;
    [SerializeField] Transform plazaCenter;
    [SerializeField] float plazaRadius = 7.5f;
    [SerializeField] Transform cameraPivot;
    [SerializeField] GameObject simPrefab;
    [SerializeField] RuntimeAnimatorController simController;
    [SerializeField] float simScale = 1.5f;

    readonly List<SimAgent> sims = new List<SimAgent>();
    public IReadOnlyList<SimAgent> Sims => sims;
    public Vector3 Pivot => cameraPivot != null ? cameraPivot.position : transform.position;
    public VenueAnchor[] Venues => venues;

    void OnEnable()
    {
        if (tower == null) return;
        tower.ManifestApplied += Populate;
        if (tower.Manifest != null) Populate(tower.Manifest);
    }

    void OnDisable()
    {
        if (tower != null) tower.ManifestApplied -= Populate;
    }

    // ---- Population ---------------------------------------------------------------------------

    public void Populate(TowerFloors.CityManifest m)
    {
        Clear();
        if (venues == null) return;
        float mid = (northLaneZ + southLaneZ) * 0.5f;
        foreach (var v in venues)
        {
            v.def = SimProfile.FindVenue(m, v.id);
            v.north = v.door != null && v.door.position.z > mid;
            if (v.sign != null) v.sign.text = v.def?.name ?? v.id;
            if (v.signMeta != null) v.signMeta.text = v.def != null ? $"{v.def.kind} · {v.def.regulars} regular{(v.def.regulars == 1 ? "" : "s")}" : "";
        }

        var list = m?.commerce?.coworkers;
        if (list == null || simPrefab == null) return;
        var rng = new System.Random(list.Length * 7919);
        foreach (var c in list)
        {
            var v = Venue(c.venueId) ?? Venue("plaza") ?? venues[0];
            var go = Instantiate(simPrefab, SpotAt(v, rng), Quaternion.Euler(0f, (float)rng.NextDouble() * 360f, 0f), transform);
            go.name = "Coworker";
            go.transform.localScale = Vector3.one * simScale;
            Hide(go);

            var anim = go.GetComponentInChildren<Animator>();
            if (anim == null) anim = go.AddComponent<Animator>();
            anim.runtimeAnimatorController = simController;
            anim.cullingMode = AnimatorCullingMode.CullUpdateTransforms;

            var col = go.AddComponent<CapsuleCollider>();
            col.center = new Vector3(0f, 0.9f, 0f);
            col.height = 1.9f;
            col.radius = 0.45f;

            var sim = go.AddComponent<SimAgent>();
            sim.kind = SimAgent.Kind.Coworker;
            sim.simId = c.id;
            sim.animator = anim;
            sim.body = go.GetComponentInChildren<Renderer>();
            sim.Profile = SimProfile.ForCoworker(c, m, list);
            sim.Tint(Shade(sim.Profile.color, c.id));

            var brain = go.AddComponent<CoworkerSim>();
            brain.Setup(this, v, Drive(m, c));
            sims.Add(sim);
        }
        Debug.Log($"[Commerce] {sims.Count} coworkers out on the street.");
    }

    public void Clear()
    {
        foreach (var s in sims) if (s != null) Destroy(s.gameObject);
        sims.Clear();
    }

    static void Hide(GameObject go)
    {
        foreach (var t in go.GetComponentsInChildren<Transform>(true)) t.gameObject.hideFlags = HideFlags.DontSave;
    }

    // A venue's colour, nudged per Sim so regulars of one place are related but not identical.
    static Color Shade(Color c, string id)
    {
        int h = id != null ? id.GetHashCode() : 0;
        Color.RGBToHSV(c, out var hue, out var sat, out var val);
        hue = Mathf.Repeat(hue + ((h & 0xff) / 255f - 0.5f) * 0.08f, 1f);
        val = Mathf.Clamp01(val * (0.8f + ((h >> 8) & 0xff) / 255f * 0.35f));
        return Color.HSVToRGB(hue, sat, val);
    }

    static CoworkerSim.DriveData Drive(TowerFloors.CityManifest m, TowerFloors.Coworker c)
    {
        var d = new CoworkerSim.DriveData { roam = 0f, social = 0f, pace = 0f };
        var idles = new List<string>();
        int n = 0;
        if (c.traits != null)
            foreach (var id in c.traits)
            {
                var t = SimProfile.FindTrait(m, id);
                if (t == null) continue;
                d.roam += t.roam; d.social += t.social; d.pace += t.pace <= 0f ? 1f : t.pace; n++;
                if (t.idle != null) idles.AddRange(t.idle);
            }
        if (n == 0) { d.roam = 0.3f; d.social = 0.4f; d.pace = 1f; }
        else { d.roam /= n; d.social /= n; d.pace /= n; }
        if (idles.Count == 0) idles.AddRange(new[] { "Idle", "Weight Shift", "Looking Around" });
        idles.Add("Idle");
        d.idles = idles.ToArray();
        return d;
    }

    // ---- Places & routes ------------------------------------------------------------------------

    public VenueAnchor Venue(string id)
    {
        if (venues == null) return null;
        foreach (var v in venues) if (v.id == id) return v;
        return null;
    }

    public VenueAnchor RandomVenue(VenueAnchor except, System.Random rng = null)
    {
        if (venues == null || venues.Length == 0) return null;
        for (int i = 0; i < 8; i++)
        {
            var v = venues[rng != null ? rng.Next(venues.Length) : UnityEngine.Random.Range(0, venues.Length)];
            if (v != except) return v;
        }
        return venues[0];
    }

    /// <summary>A free-ish standing spot at a venue: on the sidewalk in front of the door, or around the fountain.</summary>
    public Vector3 SpotAt(VenueAnchor v, System.Random rng = null)
    {
        float r1 = rng != null ? (float)rng.NextDouble() : UnityEngine.Random.value;
        float r2 = rng != null ? (float)rng.NextDouble() : UnityEngine.Random.value;
        if (v.plaza)
        {
            var c = plazaCenter != null ? plazaCenter.position : v.door.position;
            float a = r1 * Mathf.PI * 2f, rad = plazaRadius + r2 * 3f;
            return new Vector3(c.x + Mathf.Cos(a) * rad, 0f, c.z + Mathf.Sin(a) * rad);
        }
        var d = v.door.position;
        float along = (r1 * 2f - 1f) * v.halfWidth * 0.8f;
        float fromWall = 0.6f + r2 * 2.2f;          // metres out from the shop front
        float zSign = v.north ? -1f : 1f;           // north shops face -z, south +z
        return new Vector3(d.x + along, 0f, d.z + zSign * fromWall);
    }

    /// <summary>Waypoints from a position to a spot at a venue, keeping to the sidewalks.</summary>
    public List<Vector3> Route(Vector3 from, VenueAnchor to, Vector3 spot)
    {
        var pts = new List<Vector3>();
        float fromLane = Mathf.Abs(from.z - northLaneZ) < Mathf.Abs(from.z - southLaneZ) ? northLaneZ : southLaneZ;
        bool fromPlaza = from.x > laneMaxX + 1f;
        float toLane = to.plaza ? fromLane : to.north ? northLaneZ : southLaneZ;
        float toX = to.plaza ? laneMaxX : Mathf.Clamp(spot.x, laneMinX, laneMaxX);

        if (fromPlaza) pts.Add(new Vector3(laneMaxX, 0f, toLane));
        else pts.Add(new Vector3(Mathf.Clamp(from.x, laneMinX, laneMaxX), 0f, fromLane));

        float laneNow = fromPlaza ? toLane : fromLane;
        if (!Mathf.Approximately(laneNow, toLane))
        {
            // Cross the street where we stand.
            pts.Add(new Vector3(pts[pts.Count - 1].x, 0f, toLane));
        }
        pts.Add(new Vector3(toX, 0f, toLane));
        pts.Add(spot);
        return pts;
    }
}
