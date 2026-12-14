using System;
using System.Collections.Generic;
using TMPro;
using UnityEngine;

/// <summary>
/// The Construction district: Claude Code (cloud) as job sites, built with Blockout pieces.
///
///   channel  → a job site: fenced dirt plot, site office (shipping container), a sign in the
///              channel's colour, and a building that rises with activity: finished floors in
///              concrete, the floor being built as a glowing hologram with scaffolding.
///   agent    → the site's foreman (yellow vest, white hard hat)
///   session  → a work crew (orange vest, hard hat) hauling between the material pile and the
///              building; sessions are assigned to the channel active when they started
///   files    → the material pile (crates and pallets)
///   routine  → a tower crane in the yard, turning while autonomy is on
///
/// Everything is spawned from the city manifest (scripts/import-claude-export.mjs) and is DontSave.
/// Blockout's own materials use built-in-pipeline shaders, so every piece gets a URP material here.
/// </summary>
public class ConstructionDistrict : MonoBehaviour, StageRunner.IStationProvider
{
    [SerializeField] TowerFloors tower;
    [SerializeField] Transform origin;                 // centre of the first plot
    [SerializeField] float plotSize = 34f, plotGap = 12f;
    [SerializeField] int columns = 3;

    [Header("Blockout pieces")]
    [SerializeField] GameObject blockPrefab;           // a 1 m block, scaled for buildings and cranes
    [SerializeField] GameObject fencePrefab;
    [SerializeField] GameObject conePrefab;
    [SerializeField] GameObject barricadePrefab;
    [SerializeField] GameObject cratePrefab;
    [SerializeField] GameObject palletPrefab;
    [SerializeField] GameObject containerPrefab;
    [SerializeField] GameObject skipPrefab;
    [SerializeField] GameObject toolboxPrefab;

    [Header("Materials (URP)")]
    [SerializeField] Material concrete;
    [SerializeField] Material hologram;
    [SerializeField] Material safety;
    [SerializeField] Material steel;
    [SerializeField] Material wood;
    [SerializeField] Material dirt;
    [SerializeField] Material signPlate;
    [SerializeField] Material hardHat;

    [Header("Sims")]
    [SerializeField] GameObject simPrefab;
    [SerializeField] RuntimeAnimatorController simController;
    [SerializeField] float simScale = 1.7f;

    /// <summary>A tappable thing that isn't a Sim: a site (building, office, sign) or a crane.</summary>
    public class Target : MonoBehaviour { public string kind; public string id; }

    class SiteView { public TowerFloors.Site site; public Vector3 centre; public Vector3 pile; public Vector3 door; public Vector3 office; public readonly List<Renderer> holo = new List<Renderer>(); public int crews; }
    class CraneView { public TowerFloors.Crane crane; public Transform jib; public float speed; }

    readonly List<SimAgent> sims = new List<SimAgent>();
    readonly Dictionary<string, SiteView> sites = new Dictionary<string, SiteView>();
    readonly List<CraneView> cranes = new List<CraneView>();
    readonly List<GameObject> spawned = new List<GameObject>();
    TowerFloors.CityManifest manifest;
    Vector3 pivot;
    MaterialPropertyBlock mpb;
    static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");

    public IReadOnlyList<SimAgent> Sims => sims;
    public Vector3 Pivot => pivot;
    public int SiteCount => sites.Count;
    public int CraneCount => cranes.Count;

    void OnEnable()
    {
        if (tower == null) return;
        tower.ManifestApplied += Populate;
        if (tower.Manifest != null) Populate(tower.Manifest);
    }

    void OnDisable() { if (tower != null) tower.ManifestApplied -= Populate; }

    // ---- Build ----------------------------------------------------------------------------------

    public void Populate(TowerFloors.CityManifest m)
    {
        Clear();
        manifest = m;
        pivot = origin != null ? origin.position : transform.position;
        var c = m?.construction;
        if (c?.sites == null || c.sites.Length == 0) return;

        int plot = 0;
        var centres = new List<Vector3>();
        foreach (var s in c.sites)
        {
            if (s.archived) continue;
            var centre = PlotCentre(plot++);
            centres.Add(centre);
            BuildSite(s, centre, c);
        }
        if (c.cranes != null && c.cranes.Length > 0)
        {
            var yard = PlotCentre(plot++);
            centres.Add(yard);
            BuildYard(c.cranes, yard);
        }
        var sum = Vector3.zero;
        foreach (var p in centres) sum += p;
        pivot = sum / centres.Count + Vector3.up * 4f;
        Debug.Log($"[Construction] {sites.Count} job sites, {sims.Count} workers, {cranes.Count} cranes.");
    }

    Vector3 PlotCentre(int i)
    {
        var o = origin != null ? origin.position : transform.position;
        int col = i % Mathf.Max(1, columns), row = i / Mathf.Max(1, columns);
        return o + new Vector3(-col * (plotSize + plotGap), 0f, row * (plotSize + plotGap));
    }

    void BuildSite(TowerFloors.Site s, Vector3 centre, TowerFloors.Construction c)
    {
        var view = new SiteView { site = s, centre = centre };
        var root = Spawn(new GameObject("Site_" + s.name));
        root.transform.position = centre;
        Color siteColor = SimProfile.SiteColor(s.color);
        float half = plotSize * 0.5f;

        // Dirt plot and fence (open at the front, -z, where the street camera looks from).
        Box(root.transform, centre + new Vector3(0f, 0.03f, 0f), new Vector3(plotSize, 0.06f, plotSize), dirt, false);
        FenceLine(root.transform, centre + new Vector3(-half, 0f, half), centre + new Vector3(half, 0f, half));
        FenceLine(root.transform, centre + new Vector3(-half, 0f, -half), centre + new Vector3(-half, 0f, half));
        FenceLine(root.transform, centre + new Vector3(half, 0f, -half), centre + new Vector3(half, 0f, half));
        FenceLine(root.transform, centre + new Vector3(-half, 0f, -half), centre + new Vector3(-5f, 0f, -half));
        FenceLine(root.transform, centre + new Vector3(5f, 0f, -half), centre + new Vector3(half, 0f, -half));

        // The building: finished floors, then the floor being built (hologram + scaffold poles).
        int floors = SimProfile.SiteFloors(s);
        const float floorH = 3.6f, foot = 13f;
        var bCentre = centre + new Vector3(2f, 0f, 4f);
        var building = new GameObject("Building");
        building.transform.SetParent(root.transform, true);
        AddTarget(building, "site", s.id);
        for (int f = 0; f < floors; f++)
        {
            Box(building.transform, bCentre + Vector3.up * (f * floorH + floorH * 0.5f), new Vector3(foot, floorH - 0.25f, foot), concrete, true);
            // window band in the site's colour
            Tint(Box(building.transform, bCentre + new Vector3(0f, f * floorH + floorH * 0.55f, -foot * 0.5f - 0.05f), new Vector3(foot * 0.8f, 0.9f, 0.08f), signPlate, false), siteColor * 0.85f);
            Box(building.transform, bCentre + Vector3.up * ((f + 1) * floorH - 0.12f), new Vector3(foot + 0.6f, 0.25f, foot + 0.6f), concrete, false);
        }
        float top = floors * floorH;
        var holo = Box(building.transform, bCentre + Vector3.up * (top + floorH * 0.5f), new Vector3(foot - 0.3f, floorH, foot - 0.3f), hologram, true);
        view.holo.Add(holo.GetComponent<Renderer>());
        for (int i = 0; i < 4; i++)
        {
            float x = (i % 2 == 0 ? -1f : 1f) * (foot * 0.5f + 0.4f), z = (i < 2 ? -1f : 1f) * (foot * 0.5f + 0.4f);
            Box(building.transform, bCentre + new Vector3(x, top + floorH * 0.6f, z), new Vector3(0.25f, floorH * 1.2f, 0.25f), steel, false);
        }
        Box(building.transform, bCentre + new Vector3(0f, top + floorH * 1.2f, -foot * 0.5f - 0.4f), new Vector3(foot + 0.8f, 0.2f, 0.25f), steel, false);
        view.door = bCentre + new Vector3(0f, 0f, -foot * 0.5f - 1.5f);

        // Site office, sign, material pile, odds and ends.
        view.office = centre + new Vector3(-half + 7f, 0f, -half + 6f);
        var office = Place(containerPrefab, root.transform, view.office, 90f, siteColor);
        if (office != null) AddTarget(office, "site", s.id);
        Sign(root.transform, centre + new Vector3(-8f, 0f, -half - 1.2f), s.name,
            $"{floors} floor{(floors == 1 ? "" : "s")} · {s.messages} msgs · {s.files} files", siteColor, s.id);

        view.pile = centre + new Vector3(half - 7f, 0f, -half + 7f);
        int crates = Mathf.Clamp(2 + s.files / 8, 2, 14);
        for (int i = 0; i < crates; i++)
        {
            var p = view.pile + new Vector3((i % 3) * 1.6f - 1.6f, 0f, (i / 3 % 3) * 1.6f - 1.6f) + Vector3.up * (i / 9) * 1.1f;
            Place(i % 4 == 3 ? palletPrefab : cratePrefab, root.transform, p, (i * 37) % 90, null, i % 4 == 3 ? wood : wood);
        }
        Place(skipPrefab, root.transform, centre + new Vector3(half - 5f, 0f, half - 5f), 0f, null, steel);
        Place(toolboxPrefab, root.transform, view.door + new Vector3(3f, 0f, 0f), 20f, null, safety);
        for (int i = 0; i < 3; i++) Place(conePrefab, root.transform, centre + new Vector3(-4f + i * 4f, 0f, -half + 1f), 0f, null, safety);
        Place(barricadePrefab, root.transform, centre + new Vector3(0f, 0f, -half - 0.5f), 0f, null, safety);

        // People: the foreman by the office, the crews on the job.
        var crewList = new List<TowerFloors.Crew>();
        if (c.crews != null) foreach (var cr in c.crews) if (cr.siteId == s.id) crewList.Add(cr);
        view.crews = crewList.Count;
        if (!string.IsNullOrEmpty(s.foreman))
        {
            var f = Worker(view.office + new Vector3(3f, 0f, 1.5f), new Color(0.98f, 0.80f, 0.18f), Color.white, SimProfile.ForForeman(s, crewList.Count));
            if (f != null) f.idlePool = new[] { "Looking Around", "Talking", "Thinking", "Weight Shift" };
        }
        for (int i = 0; i < crewList.Count; i++)
        {
            var w = Worker(view.pile + new Vector3(UnityEngine.Random.Range(-3f, 3f), 0f, UnityEngine.Random.Range(2f, 4f)),
                new Color(0.96f, 0.52f, 0.16f), new Color(1f, 0.62f, 0.12f), SimProfile.ForCrew(crewList[i], s, i));
            if (w == null) continue;
            var job = w.gameObject.AddComponent<CrewJob>();
            job.Setup(w, view.pile, view.door, i);
        }
        sites[s.id] = view;
    }

    void BuildYard(TowerFloors.Crane[] list, Vector3 centre)
    {
        var root = Spawn(new GameObject("Yard"));
        root.transform.position = centre;
        Box(root.transform, centre + new Vector3(0f, 0.03f, 0f), new Vector3(plotSize, 0.06f, plotSize), dirt, false);
        float half = plotSize * 0.5f;
        FenceLine(root.transform, centre + new Vector3(-half, 0f, half), centre + new Vector3(half, 0f, half));
        Place(containerPrefab, root.transform, centre + new Vector3(-half + 7f, 0f, -half + 6f), 90f, new Color(0.95f, 0.75f, 0.15f));
        Sign(root.transform, centre + new Vector3(-8f, 0f, -half - 1.2f), "Crane yard", $"{list.Length} scheduled routine{(list.Length == 1 ? "" : "s")}", new Color(0.95f, 0.75f, 0.15f), null);

        for (int i = 0; i < list.Length; i++)
        {
            var r = list[i];
            var basePos = centre + new Vector3((i - (list.Length - 1) * 0.5f) * 14f, 0f, 3f);
            var crane = new GameObject("Crane_" + r.name);
            crane.transform.SetParent(root.transform, false);
            crane.transform.position = basePos;
            AddTarget(crane, "crane", r.id);
            float mast = 26f + i * 4f;
            Box(crane.transform, basePos + Vector3.up * 0.5f, new Vector3(4f, 1f, 4f), concrete, false);
            Box(crane.transform, basePos + Vector3.up * (mast * 0.5f + 1f), new Vector3(1.3f, mast, 1.3f), steel, true);
            var jib = new GameObject("Jib").transform;
            jib.SetParent(crane.transform, false);
            jib.position = basePos + Vector3.up * (mast + 1.6f);
            Box(jib, jib.position + new Vector3(0f, 0f, 9f), new Vector3(1.0f, 1.0f, 22f), steel, true);           // jib
            Box(jib, jib.position + new Vector3(0f, 0f, -5.5f), new Vector3(1.0f, 1.0f, 7f), steel, false);         // counter-jib
            Box(jib, jib.position + new Vector3(0f, -0.6f, -8f), new Vector3(2.2f, 2.2f, 2.2f), concrete, false);   // counterweight
            Box(jib, jib.position + new Vector3(0f, 1.2f, 0.8f), new Vector3(1.6f, 1.6f, 1.6f), r.enabled ? safety : concrete, false); // cab
            Box(jib, jib.position + new Vector3(0f, -6f, 16f), new Vector3(0.08f, 12f, 0.08f), steel, false);       // cable
            Place(i % 2 == 0 ? cratePrefab : palletPrefab, jib, jib.position + new Vector3(0f, -13f, 16f), 0f, null, wood);
            jib.rotation = Quaternion.Euler(0f, 40f + i * 110f, 0f);
            Sign(root.transform, basePos + new Vector3(0f, 0f, -4.5f), r.name, SimProfile.CronText(r.cron, r.runOnceAt), new Color(0.95f, 0.75f, 0.15f), null, "crane", r.id);
            cranes.Add(new CraneView { crane = r, jib = jib, speed = r.enabled ? 6f + i * 2f : 0f });
        }
    }

    // ---- Pieces --------------------------------------------------------------------------------

    GameObject Spawn(GameObject go)
    {
        go.transform.SetParent(transform, true);
        spawned.Add(go);
        return go;
    }

    // A 1 m block (Blockout), scaled to size, centred at the point.
    GameObject Box(Transform parent, Vector3 centre, Vector3 size, Material mat, bool collider)
    {
        GameObject go;
        if (blockPrefab != null) go = Instantiate(blockPrefab, parent);
        else go = GameObject.CreatePrimitive(PrimitiveType.Cube);
        StripTools(go);
        go.transform.SetParent(parent, true);
        go.transform.rotation = parent != null ? parent.rotation : Quaternion.identity;
        go.transform.localScale = Vector3.one;
        // Fit: measure the piece once, then scale and centre it on the requested box.
        var b = Bounds(go);
        var s = b.size;
        go.transform.localScale = new Vector3(size.x / Mathf.Max(0.001f, s.x), size.y / Mathf.Max(0.001f, s.y), size.z / Mathf.Max(0.001f, s.z));
        b = Bounds(go);
        go.transform.position += centre - b.center;
        Paint(go, mat);
        foreach (var c in go.GetComponentsInChildren<Collider>()) c.enabled = collider;
        if (collider && go.GetComponentInChildren<Collider>() == null) go.AddComponent<BoxCollider>();
        Hide(go);
        return go;
    }

    // A Blockout prop, standing on the ground at the point.
    GameObject staging;

    GameObject Place(GameObject prefab, Transform parent, Vector3 groundPoint, float yaw, Color? tint, Material mat = null)
    {
        if (prefab == null) return null;
        // Spawn under an inactive holder so mirrored child colliders (the container's doors) can be
        // removed before physics ever sees them; otherwise Unity warns about negative scale.
        if (staging == null)
        {
            staging = new GameObject("Staging") { hideFlags = HideFlags.HideAndDontSave };
            staging.SetActive(false);
        }
        var go = Instantiate(prefab, staging.transform);
        foreach (var c in go.GetComponentsInChildren<Collider>(true))
        {
            var ls = c.transform.lossyScale;
            if (ls.x * ls.y * ls.z < 0f || c is MeshCollider) DestroyImmediate(c);
        }
        go.transform.SetParent(parent, false);
        StripTools(go);
        // Keep the prefab's own root rotation (Blender exports often stand a model up with -90° X).
        go.transform.rotation = Quaternion.Euler(0f, yaw, 0f) * prefab.transform.rotation;
        go.transform.position = groundPoint;
        var b = Bounds(go);
        go.transform.position += new Vector3(groundPoint.x - b.center.x, groundPoint.y - b.min.y, groundPoint.z - b.center.z);
        Paint(go, mat != null ? mat : concrete);
        if (tint.HasValue) Tint(go, tint.Value);
        Hide(go);
        return go;
    }

    void FenceLine(Transform parent, Vector3 a, Vector3 b)
    {
        if (fencePrefab == null) return;
        var probe = Instantiate(fencePrefab);
        float len = Mathf.Max(Bounds(probe).size.x, 0.5f);
        Destroy(probe);
        var dir = b - a; float total = dir.magnitude;
        if (total < 0.1f) return;
        int n = Mathf.Max(1, Mathf.RoundToInt(total / len));
        float yaw = Mathf.Atan2(dir.x, dir.z) * Mathf.Rad2Deg - 90f;
        for (int i = 0; i < n; i++)
            Place(fencePrefab, parent, a + dir * ((i + 0.5f) / n), yaw, null, steel);
    }

    void Sign(Transform parent, Vector3 ground, string title, string meta, Color band, string siteId, string kind = "site", string id = null)
    {
        var sign = new GameObject("Sign");
        sign.transform.SetParent(parent, true);
        sign.transform.position = ground;
        Box(sign.transform, ground + new Vector3(-3.6f, 1.6f, 0f), new Vector3(0.2f, 3.2f, 0.2f), steel, false);
        Box(sign.transform, ground + new Vector3(3.6f, 1.6f, 0f), new Vector3(0.2f, 3.2f, 0.2f), steel, false);
        var plate = Box(sign.transform, ground + new Vector3(0f, 3.4f, 0.05f), new Vector3(8f, 2.4f, 0.12f), signPlate, true);
        Tint(Box(sign.transform, ground + new Vector3(0f, 2.3f, -0.02f), new Vector3(8f, 0.3f, 0.1f), signPlate, false), band);
        Text(sign.transform, ground + new Vector3(0f, 3.85f, -0.1f), title, 7.4f, 9f, FontStyles.Bold, Color.white);
        Text(sign.transform, ground + new Vector3(0f, 2.85f, -0.1f), meta, 7.4f, 5f, FontStyles.Normal, new Color(0.75f, 0.78f, 0.83f));
        if (id != null) AddTarget(plate, kind, id);
        else if (siteId != null) AddTarget(plate, "site", siteId);
    }

    void Text(Transform parent, Vector3 pos, string words, float width, float size, FontStyles style, Color color)
    {
        var go = new GameObject("Text", typeof(RectTransform));
        go.transform.SetParent(parent, true);
        go.transform.position = pos;
        var t = go.AddComponent<TextMeshPro>();
        t.rectTransform.sizeDelta = new Vector2(width, size * 0.16f);
        t.fontSize = size; t.enableAutoSizing = true; t.fontSizeMin = size * 0.35f; t.fontSizeMax = size;
        t.fontStyle = style; t.color = color; t.alignment = TextAlignmentOptions.Center;
        t.textWrappingMode = TextWrappingModes.NoWrap; t.overflowMode = TextOverflowModes.Ellipsis;
        t.text = words;
        Hide(go);
    }

    SimAgent Worker(Vector3 pos, Color vest, Color hat, SimProfile profile)
    {
        if (simPrefab == null) return null;
        var go = Instantiate(simPrefab, transform);
        go.name = profile.name;
        go.transform.position = pos;
        go.transform.rotation = Quaternion.Euler(0f, UnityEngine.Random.Range(0f, 360f), 0f);
        go.transform.localScale = Vector3.one * simScale;
        var anim = go.GetComponentInChildren<Animator>();
        if (anim == null) anim = go.AddComponent<Animator>();
        anim.runtimeAnimatorController = simController;
        anim.applyRootMotion = false;
        var col = go.AddComponent<CapsuleCollider>();
        col.center = new Vector3(0f, 0.95f, 0f); col.height = 1.9f; col.radius = 0.55f;
        var sim = go.AddComponent<SimAgent>();
        sim.kind = SimAgent.Kind.Agent;
        sim.simId = profile.id;
        sim.animator = anim;
        sim.body = go.GetComponentInChildren<Renderer>();
        sim.walkSpeed = 2f;
        sim.Profile = profile;
        sim.Tint(vest);
        // Hard hat on the head bone.
        var head = anim.isHuman ? anim.GetBoneTransform(HumanBodyBones.Head) : null;
        if (head != null)
        {
            var h = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            Destroy(h.GetComponent<Collider>());
            h.name = "HardHat";
            h.transform.position = head.position + Vector3.up * 0.17f * simScale;
            h.transform.localScale = new Vector3(0.34f, 0.17f, 0.34f) * simScale;
            h.transform.SetParent(head, true);
            var r = h.GetComponent<Renderer>();
            r.sharedMaterial = hardHat != null ? hardHat : safety;
            mpb ??= new MaterialPropertyBlock();
            mpb.SetColor(BaseColorId, hat);
            r.SetPropertyBlock(mpb);
        }
        Hide(go);
        sims.Add(sim);
        return sim;
    }

    static Bounds Bounds(GameObject go)
    {
        var rs = go.GetComponentsInChildren<Renderer>();
        if (rs.Length == 0) return new Bounds(go.transform.position, Vector3.one);
        var b = rs[0].bounds;
        foreach (var r in rs) b.Encapsulate(r.bounds);
        return b;
    }

    static void Paint(GameObject go, Material mat)
    {
        if (mat == null) return;
        foreach (var r in go.GetComponentsInChildren<Renderer>())
        {
            var mats = r.sharedMaterials;
            for (int i = 0; i < mats.Length; i++) mats[i] = mat;
            r.sharedMaterials = mats;
        }
    }

    void Tint(GameObject go, Color c)
    {
        mpb ??= new MaterialPropertyBlock();
        mpb.SetColor(BaseColorId, c);
        foreach (var r in go.GetComponentsInChildren<Renderer>()) r.SetPropertyBlock(mpb);
    }

    static void AddTarget(GameObject go, string kind, string id)
    {
        var t = go.AddComponent<Target>();
        t.kind = kind; t.id = id;
        bool hasCollider = false;
        foreach (var c in go.GetComponentsInChildren<Collider>()) if (c.enabled) { hasCollider = true; break; }
        if (!hasCollider)
        {
            var b = Bounds(go);
            var box = go.AddComponent<BoxCollider>();
            box.center = go.transform.InverseTransformPoint(b.center);
            var ls = go.transform.lossyScale;
            box.size = new Vector3(b.size.x / Mathf.Max(0.001f, ls.x), b.size.y / Mathf.Max(0.001f, ls.y), b.size.z / Mathf.Max(0.001f, ls.z));
        }
    }

    // Blockout prefabs carry the tool's own (editor-side) component; nothing of it should run here.
    static void StripTools(GameObject go)
    {
        foreach (var mb in go.GetComponentsInChildren<MonoBehaviour>(true)) Destroy(mb);
    }

    static void Hide(GameObject go)
    {
        foreach (var t in go.GetComponentsInChildren<Transform>(true)) t.gameObject.hideFlags = HideFlags.DontSave;
    }

    public void Clear()
    {
        foreach (var s in sims) if (s != null) Destroy(s.gameObject);
        foreach (var g in spawned) if (g != null) Destroy(g);
        sims.Clear(); spawned.Clear(); sites.Clear(); cranes.Clear();
    }

    // ---- Life ----------------------------------------------------------------------------------

    void Update()
    {
        float speed = SimAgent.WorldSpeed;
        foreach (var c in cranes)
            if (c.jib != null && c.speed > 0f) c.jib.Rotate(0f, c.speed * speed * Time.deltaTime, 0f, Space.World);

        // The floor being built shimmers.
        float a = 0.28f + Mathf.Sin(Time.time * 2.2f) * 0.08f;
        mpb ??= new MaterialPropertyBlock();
        foreach (var v in sites.Values)
            foreach (var r in v.holo)
            {
                if (r == null) continue;
                mpb.SetColor(BaseColorId, new Color(0.35f, 0.85f, 1f, a));
                r.SetPropertyBlock(mpb);
            }
    }

    // ---- Taps: Sims, sites, cranes -------------------------------------------------------------

    static readonly Color Info = new Color(0.27f, 0.78f, 0.98f);
    static readonly Color Soon = new Color(0.93f, 0.78f, 0.25f);

    public void Tapped(Vector2 screen, SimAgent sim, Target target)
    {
        var hud = SimsHud.Instance;
        if (hud == null) return;
        var options = new List<(string, Action)>();

        if (sim != null && sim.Profile != null)
        {
            SimSelection.Select(sim);
            var p = sim.Profile;
            string siteId = SiteIdOf(sim);
            bool foreman = p.id.StartsWith("foreman:");
            if (foreman)
            {
                options.Add(("Site report", () => ShowSite(siteId)));
                options.Add(("Roll call", () => { sim.Play("Talking"); hud.Notify($"{p.name}: roll call", RollCall(siteId), Info); }));
            }
            else
            {
                options.Add(("What are you building?", () =>
                {
                    sim.Play("Talking");
                    hud.Notify(p.name, $"\"{p.subtitle}. {(p.career.Count > 0 ? p.career[0].label + "." : "")}\"", Info);
                }));
                options.Add(("Site report", () => ShowSite(siteId)));
            }
            options.Add(("Send a work order…", () => HostBridge.Send("work.open", "site:" + siteId)));
            if (foreman) options.Add(("Promote…", () => HostBridge.Send("work.trust", "site:" + siteId)));
            options.Add(("Take a break", () => { sim.Play("Weight Shift"); hud.Notify(p.name, "Taking five.", Info); }));
            hud.OpenMenu(screen, p.name, options);
            return;
        }

        if (target == null) return;
        var profile = ProfileFor(target);
        if (profile == null) return;
        SimSelection.Clear();
        hud.ShowSim(profile);
        if (target.kind == "crane")
        {
            options.Add(("Schedule", () => hud.Notify(profile.name, profile.traits.Count > 0 ? profile.traits[0].label : "No schedule", Info)));
            options.Add(("Run history", () => hud.Notify(profile.name, profile.career.Count > 0 ? $"{profile.career[0].label}. {profile.career[0].detail}" : "No runs yet.", Info)));
            options.Add(("Pause the routine…", () => hud.Notify("Routines", "Pausing and editing routines from the city isn't connected yet; manage them in Claude for now.", Soon)));
        }
        else
        {
            string id = target.id;
            options.Add(("Roll call", () => hud.Notify($"{profile.name}: roll call", RollCall(id), Info)));
            options.Add(("Visit the foreman", () => VisitForeman(id)));
            options.Add(("Send a work order…", () => HostBridge.Send("work.open", "site:" + id)));
            options.Add(("Work history", () => HostBridge.Send("work.history", "site:" + id)));
            // A project folder on your PC (the local runner): its real Claude Code jobs.
            if (id.StartsWith("ws:")) options.Add(("Claude Code jobs", () => HostBridge.Send("jobs.open", id.Substring(3))));
        }
        hud.OpenMenu(screen, profile.name, options);
    }

    // Work-order stations for a foreman (StageRunner): the office is the desk, the site sign the
    // whiteboard, the building door the workbench, the material pile the review table, the gate
    // the approval counter, the skip the outbox.
    public bool TryStation(SimAgent sim, string stage, out Vector3 point)
    {
        point = default;
        if (sim == null || sim.Profile == null || !sim.Profile.id.StartsWith("foreman:")) return false;
        if (!sites.TryGetValue(sim.Profile.id.Substring("foreman:".Length), out var v)) return false;
        float half = plotSize * 0.5f;
        switch (stage)
        {
            case "premise": point = v.centre + new Vector3(-8f, 0f, -half + 1.8f); break;
            case "build": point = v.door + new Vector3(-1.5f, 0f, 0f); break;
            case "verify": point = v.pile + new Vector3(-3.5f, 0f, 0f); break;
            case "approve": point = v.centre + new Vector3(0f, 0f, -half + 2.5f); break;
            case "done": point = v.centre + new Vector3(half - 7.5f, 0f, half - 5f); break;
            default: point = v.office + new Vector3(3f, 0f, 1.5f); break;
        }
        return true;
    }

    void ShowSite(string siteId)
    {
        if (siteId == null || !sites.TryGetValue(siteId, out var v)) return;
        SimSelection.Clear();
        SimsHud.Instance?.ShowSim(SimProfile.ForSite(v.site, v.crews));
    }

    void VisitForeman(string siteId)
    {
        foreach (var s in sims)
            if (s.Profile != null && s.Profile.id == "foreman:" + siteId)
            {
                SimSelection.Select(s);
                FindAnyObjectByType<CityNavigator>()?.FocusOn(s);
                return;
            }
        SimsHud.Instance?.Notify("No foreman", "This channel has no agent yet.", Soon);
    }

    // ---- Lookups for the HUD -------------------------------------------------------------------

    public SimProfile ProfileFor(Target t)
    {
        var c = manifest?.construction;
        if (t == null || c == null) return null;
        if (t.kind == "site" && sites.TryGetValue(t.id, out var v)) return SimProfile.ForSite(v.site, v.crews);
        if (t.kind == "crane" && c.cranes != null) foreach (var r in c.cranes) if (r.id == t.id) return SimProfile.ForCrane(r);
        return null;
    }

    public string RollCall(string siteId)
    {
        if (!sites.TryGetValue(siteId ?? "", out var v)) return "";
        var names = new List<string>();
        foreach (var s in sims) if (s.Profile != null && s.Profile.id.StartsWith("crew:") && s.Profile.career.Count > 0 && s.Profile.career[0].label.EndsWith(v.site.name)) names.Add($"{s.Profile.name} ({s.Profile.subtitle})");
        return names.Count == 0 ? "No crews on this site." : string.Join("; ", names);
    }

    public string SiteIdOf(SimAgent sim)
    {
        if (sim?.Profile == null) return null;
        if (sim.Profile.id.StartsWith("foreman:")) return sim.Profile.id.Substring("foreman:".Length);
        foreach (var v in sites.Values) if (sim.Profile.career.Count > 0 && sim.Profile.career[0].label.EndsWith(v.site.name)) return v.site.id;
        return null;
    }
}

/// <summary>A crew's day on site: haul from the material pile to the building, stop, look busy, repeat.</summary>
public class CrewJob : MonoBehaviour
{
    SimAgent sim;
    Vector3 pile, door;
    float wait;
    bool toBuilding;
    static readonly string[] Busy = { "Weight Shift", "Thinking", "Looking Around", "Idle" };

    public void Setup(SimAgent s, Vector3 pilePoint, Vector3 doorPoint, int index)
    {
        sim = s; pile = pilePoint; door = doorPoint;
        sim.cycleIdles = false;
        wait = 1f + index * 1.3f;
        toBuilding = index % 2 == 0;
    }

    void Update()
    {
        if (sim == null || sim.Walking) return;
        float dt = Time.deltaTime * SimAgent.WorldSpeed;
        if (dt <= 0f) return;
        wait -= dt;
        if (wait > 0f) return;
        var jitter = new Vector3(UnityEngine.Random.Range(-2f, 2f), 0f, UnityEngine.Random.Range(-1f, 1f));
        var target = (toBuilding ? door : pile + new Vector3(0f, 0f, 3f)) + jitter;
        toBuilding = !toBuilding;
        sim.WalkPath(new[] { target }, () => { sim.Play(Busy[UnityEngine.Random.Range(0, Busy.Length)]); wait = UnityEngine.Random.Range(3f, 7f); });
    }
}
