using System;
using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// Stage 1: the Projects tower. Each claude.ai Project is one floor of the tower (oldest at the
/// bottom); account-level memory is the penthouse in the crown. Floors are drawn as thin bands
/// wrapped around the building's shaft: lit for projects with content, dim for empty ones,
/// accent for the selected floor. Each floor also gets a trigger-free BoxCollider so a tap or
/// click can select it.
///
/// Data arrives as the city manifest (scripts/import-claude-export.mjs) through
/// BridgeReceiver.SetCityManifest(json) → ApplyManifest. The manifest holds names, dates and
/// counts only. Nothing built here is saved into the scene (HideFlags.DontSave), so an editor
/// preview never writes project names into a .unity file.
///
/// Defaults fit MobileCity "building l 4": square shaft ±15.41 m from ~0 to ~98 m, cornice at
/// 100–104 m (the penthouse band).
/// </summary>
public class TowerFloors : MonoBehaviour
{
    // ---- Manifest contract (JsonUtility; mirrors scripts/import-claude-export.mjs) ------------

    [Serializable] public class CityManifest { public int version; public Tower tower; public Agency[] agencies; public ObjectDef[] objects; public Commerce commerce; public Household household; public Catalog catalog; public Construction construction; }
    [Serializable] public class Tower { public Floor[] floors; public Penthouse penthouse; }
    [Serializable] public class Penthouse { public int memoryFiles; }
    [Serializable]
    public class Floor
    {
        public int floor;
        public string projectId;
        public string name;
        public string createdAt;
        public string updatedAt;
        public int docs;
        public int memoryFiles;
        public int chats;
        public bool hasInstructions;
        public bool active;
        // Agency (scripts/plan-agencies.mjs)
        public string firm;
        public string firmType;
        public string industryId;
        public string irsCode;
        public Seat[] roster;
        // Sims layer (scripts/plan-sims.mjs)
        public Need[] needs;
        public int trustRung;
        public string trustTitle;
        public string mood;
        public string moodColor;
        public string moodReason;

        public Seat SeatFor(string slot)
        {
            if (roster == null) return null;
            foreach (var s in roster) if (s.slot == slot) return s;
            return null;
        }
    }
    [Serializable] public class Seat { public string slot; public string roleId; public string title; public string station; public string[] skills; }
    [Serializable] public class ObjectDef { public string id; public string label; public string scope; public string opens; public string description; }

    public ObjectDef FindObject(string id)
    {
        if (Manifest?.objects == null) return null;
        foreach (var o in Manifest.objects) if (o.id == id) return o;
        return null;
    }
    // Sims layer (scripts/plan-sims.mjs)
    [Serializable] public class Need { public string id; public string label; public float value; }
    [Serializable] public class Commerce { public Coworker[] coworkers; }
    [Serializable]
    public class Coworker
    {
        public string id; public string title; public string createdAt; public string updatedAt; public int messages;
        public string venueId; public string[] traits; public string nickname; public string occupation; public string topic;
        public int daysSince; public Need[] needs; public float friendship; public string mood; public string moodColor; public string moodReason;
    }
    [Serializable] public class Household { public string name; public float budgetUsd; public float spentUsd; public bool linked; public string autonomy; }
    [Serializable] public class Catalog { public TraitDef[] traits; public VenueDef[] venues; public SkillDef[] skills; public string[] trustRungs; public AgentKindDef[] agentKinds; }
    /// <summary>A single-function agent that lives in one room (templates/agents.json; the charter stays on the server).</summary>
    [Serializable] public class AgentKindDef { public string id; public string title; public string tagline; public string color; public string[] skills; public string[] objects; public string[] actions; }
    [Serializable] public class TraitDef { public string id; public string label; public string icon; public float roam; public float social; public float pace; public string[] idle; }
    [Serializable] public class VenueDef { public string id; public string name; public string kind; public string color; public string description; public int regulars; }
    [Serializable] public class SkillDef { public string id; public string label; public string kind; }

    // Construction district (scripts/import-claude-export.mjs, claude_code_cloud)
    [Serializable] public class Construction { public Site[] sites; public Crew[] crews; public Crane[] cranes; }
    [Serializable]
    public class Site
    {
        public string id; public string name; public string topic; public string color;
        public string createdAt; public string firstActivity; public string lastActivity;
        public int messages; public int files; public int memoryFiles; public string foreman; public bool paused; public bool archived;
    }
    [Serializable] public class Crew { public string id; public string startedAt; public int turns; public string siteId; public bool fromRoutine; }
    [Serializable]
    public class Crane
    {
        public string id; public string name; public string cron; public string runOnceAt; public bool enabled;
        public int runs; public int succeeded; public string lastRunAt; public string lastStatus; public string foreman;
    }

    [Serializable] public class Agency { public string projectId; public int floor; public Chat[] chats; }
    [Serializable] public class Chat { public string id; public string title; public string createdAt; public string updatedAt; public int messages; }

    // ---- Fit to the building ----------------------------------------------------------------

    [Header("Shaft (building-local metres)")]
    [SerializeField] float shaftBottom = 6f;
    [SerializeField] float shaftTop = 98f;
    [SerializeField] float halfWidthX = 15.41f;
    [SerializeField] float halfWidthZ = 15.41f;
    [SerializeField] float outset = 0.08f;       // bands sit just outside the wall
    [SerializeField] float bandHeight = 0.45f;

    [Header("Penthouse band (crown cornice)")]
    [SerializeField] float penthouseY = 101.2f;
    [SerializeField] float penthouseHalfWidth = 15.1f;
    [SerializeField] float penthouseBandHeight = 1.2f;

    [Header("Look")]
    [SerializeField] Material bandMaterial;        // URP Unlit; colors set per band
    [SerializeField] Color litColor = new Color(1.00f, 0.78f, 0.38f);
    [SerializeField] Color dimColor = new Color(0.16f, 0.17f, 0.20f);
    [SerializeField] Color selectedColor = new Color(0.30f, 0.85f, 1.00f);
    [SerializeField] Color penthouseColor = new Color(0.95f, 0.55f, 1.00f);

    public event Action<Floor> FloorSelected;
    /// <summary>Raised after every manifest is applied (the Commerce district and the HUD listen).</summary>
    public event Action<CityManifest> ManifestApplied;

    public CityManifest Manifest { get; private set; }
    public int FloorCount => Manifest?.tower?.floors?.Length ?? 0;
    public float FloorHeight => FloorCount > 0 ? (shaftTop - shaftBottom) / FloorCount : 0f;

    static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");
    readonly List<Renderer> bands = new List<Renderer>();
    Transform root;
    int selected = -1;
    MaterialPropertyBlock mpb;

    void Start()
    {
        // The host may have sent the manifest before this scene loaded.
        if (Manifest == null && !string.IsNullOrEmpty(BridgeReceiver.PendingCityManifest))
            ApplyManifestJson(BridgeReceiver.PendingCityManifest);
    }

    public void ApplyManifestJson(string json)
    {
        CityManifest m;
        try { m = JsonUtility.FromJson<CityManifest>(json); }
        catch (Exception e) { Debug.LogWarning($"[Tower] Bad city manifest: {e.Message}"); return; }
        ApplyManifest(m);
    }

    public void ApplyManifest(CityManifest m)
    {
        if (m?.tower?.floors == null) { Debug.LogWarning("[Tower] Manifest has no floors."); return; }
        Manifest = m;
        Rebuild();
        ManifestApplied?.Invoke(m);
        Debug.Log($"[Tower] {FloorCount} floors ({FloorHeight:F2} m each), penthouse memory {m.tower.penthouse?.memoryFiles ?? 0}");
    }

    public void SelectFloor(int floorNumber)
    {
        selected = floorNumber;
        Recolor();
        var f = FindFloor(floorNumber);
        if (f != null) FloorSelected?.Invoke(f);
    }

    public Floor FindFloor(int floorNumber)
    {
        if (Manifest?.tower?.floors == null) return null;
        foreach (var f in Manifest.tower.floors) if (f.floor == floorNumber) return f;
        return null;
    }

    /// <summary>Building-local height of the top of a floor.</summary>
    public float FloorTopY(int floorNumber) => shaftBottom + floorNumber * FloorHeight;

    /// <summary>Floor number under a world-space point (for picking), or -1.</summary>
    public int FloorAt(Vector3 worldPoint)
    {
        if (FloorCount == 0) return -1;
        float y = transform.InverseTransformPoint(worldPoint).y;
        if (y < shaftBottom || y > shaftTop) return -1;
        return Mathf.Clamp(Mathf.FloorToInt((y - shaftBottom) / FloorHeight) + 1, 1, FloorCount);
    }

    // ---- Build ------------------------------------------------------------------------------

    void Rebuild()
    {
        if (root != null) DestroyImmediateSafe(root.gameObject);
        bands.Clear();

        root = new GameObject("FloorBands").transform;
        root.gameObject.hideFlags = HideFlags.DontSave;
        root.SetParent(transform, false);

        float h = FloorHeight;
        foreach (var f in Manifest.tower.floors)
        {
            float y = shaftBottom + (f.floor - 1) * h;
            var band = Ring($"Floor_{f.floor:00}", y, bandHeight, halfWidthX + outset, halfWidthZ + outset);
            // Picking volume covers the whole storey, not just the band.
            var col = band.AddComponent<BoxCollider>();
            col.center = new Vector3(0f, h * 0.5f - bandHeight * 0.5f, 0f);
            col.size = new Vector3((halfWidthX + outset) * 2f, h, (halfWidthZ + outset) * 2f);
            bands.Add(band.GetComponent<Renderer>());
        }

        var pent = Ring("Penthouse", penthouseY, penthouseBandHeight, penthouseHalfWidth + outset, penthouseHalfWidth + outset);
        bands.Add(pent.GetComponent<Renderer>()); // always last
        Recolor();
    }

    void Recolor()
    {
        if (Manifest == null) return;
        mpb ??= new MaterialPropertyBlock();
        var floors = Manifest.tower.floors;
        for (int i = 0; i < bands.Count; i++)
        {
            Color c;
            if (i == bands.Count - 1) c = penthouseColor;
            else if (floors[i].floor == selected) c = selectedColor;
            else c = floors[i].active ? litColor : dimColor;
            mpb.SetColor(BaseColorId, c);
            bands[i].SetPropertyBlock(mpb);
        }
    }

    // A four-sided band (no top or bottom) around the shaft, as one mesh.
    GameObject Ring(string name, float y, float height, float hx, float hz)
    {
        var go = new GameObject(name, typeof(MeshFilter), typeof(MeshRenderer));
        go.hideFlags = HideFlags.DontSave;
        go.transform.SetParent(root, false);
        go.transform.localPosition = new Vector3(0f, y, 0f);

        var c = new[]
        {
            new Vector3(-hx, 0, -hz), new Vector3(hx, 0, -hz), new Vector3(hx, 0, hz), new Vector3(-hx, 0, hz),
        };
        var verts = new List<Vector3>();
        var tris = new List<int>();
        for (int s = 0; s < 4; s++)
        {
            var a = c[s]; var b = c[(s + 1) % 4];
            int i0 = verts.Count;
            verts.Add(a); verts.Add(b); verts.Add(b + Vector3.up * height); verts.Add(a + Vector3.up * height);
            // Outward-facing (counter-clockwise seen from outside).
            tris.AddRange(new[] { i0, i0 + 2, i0 + 1, i0, i0 + 3, i0 + 2 });
        }
        var mesh = new Mesh { name = name };
        mesh.hideFlags = HideFlags.DontSave;
        mesh.SetVertices(verts);
        mesh.SetTriangles(tris, 0);
        mesh.RecalculateNormals();
        mesh.RecalculateBounds();
        go.GetComponent<MeshFilter>().sharedMesh = mesh;
        var r = go.GetComponent<MeshRenderer>();
        r.sharedMaterial = bandMaterial;
        r.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
        r.receiveShadows = false;
        return go;
    }

    static void DestroyImmediateSafe(GameObject go)
    {
        if (Application.isPlaying) Destroy(go); else DestroyImmediate(go);
    }

    void OnDestroy()
    {
        if (root != null) DestroyImmediateSafe(root.gameObject);
    }
}
