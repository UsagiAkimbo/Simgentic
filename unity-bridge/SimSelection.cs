using UnityEngine;

/// <summary>
/// The plumbob: the green diamond that floats over the selected Sim, spinning and bobbing, tinted
/// by the Sim's mood (green fine, yellow uncomfortable, red tense). One shared instance follows
/// whichever Sim is selected. The mesh is built here, so it needs only a material (URP Unlit,
/// set by the HQ builder) to show up in a WebGL build.
/// </summary>
public class SimSelection : MonoBehaviour
{
    [SerializeField] Material material;
    [SerializeField] float size = 0.38f;

    public static SimSelection Instance { get; private set; }
    public static SimAgent Current { get; private set; }
    public static event System.Action<SimAgent> Changed;

    Transform gem;
    Renderer gemRenderer;
    MaterialPropertyBlock mpb;
    static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");

    void Awake()
    {
        Instance = this;
        var go = new GameObject("Plumbob", typeof(MeshFilter), typeof(MeshRenderer));
        go.hideFlags = HideFlags.DontSave;
        go.transform.SetParent(transform, false);
        go.GetComponent<MeshFilter>().sharedMesh = BuildMesh();
        gemRenderer = go.GetComponent<MeshRenderer>();
        gemRenderer.sharedMaterial = material;
        gemRenderer.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
        gem = go.transform;
        gem.gameObject.SetActive(false);
        mpb = new MaterialPropertyBlock();
    }

    void OnDestroy() { if (Instance == this) { Instance = null; Current = null; } }

    public static void Select(SimAgent sim)
    {
        if (Current == sim) return;
        Current = sim;
        Changed?.Invoke(sim);
        if (Instance != null) Instance.Refresh();
    }

    public static void Clear() => Select(null);

    public void Refresh()
    {
        if (gem == null) return;
        gem.gameObject.SetActive(Current != null);
        if (Current == null) return;
        var c = Current.Profile != null ? Current.Profile.moodColor : new Color(0.23f, 0.82f, 0.44f);
        mpb.SetColor(BaseColorId, c);
        gemRenderer.SetPropertyBlock(mpb);
    }

    void LateUpdate()
    {
        if (Current == null || !Current.isActiveAndEnabled)
        {
            if (gem != null && gem.gameObject.activeSelf) gem.gameObject.SetActive(false);
            return;
        }
        if (!gem.gameObject.activeSelf) gem.gameObject.SetActive(true);
        float t = Time.unscaledTime;
        float head = Current.HeadTop;
        var top = Current.transform.position + Vector3.up * (head + 0.25f + head * 0.12f + Mathf.Sin(t * 2.2f) * 0.1f);
        gem.position = top;
        gem.rotation = Quaternion.Euler(0f, t * 90f, 0f);
        float scale = size * Mathf.Clamp(head / 2.5f, 0.6f, 2f);
        gem.localScale = new Vector3(scale, scale * 1.9f, scale);
    }

    // Octahedron with a flat-shaded look (unshared vertices).
    static Mesh BuildMesh()
    {
        var top = new Vector3(0f, 1f, 0f);
        var bottom = new Vector3(0f, -1f, 0f);
        var ring = new[] { new Vector3(1f, 0f, 0f), new Vector3(0f, 0f, 1f), new Vector3(-1f, 0f, 0f), new Vector3(0f, 0f, -1f) };
        var verts = new System.Collections.Generic.List<Vector3>();
        var tris = new System.Collections.Generic.List<int>();
        for (int i = 0; i < 4; i++)
        {
            var a = ring[i]; var b = ring[(i + 1) % 4];
            int n = verts.Count;
            verts.Add(top); verts.Add(b); verts.Add(a);
            tris.Add(n); tris.Add(n + 1); tris.Add(n + 2);
            n = verts.Count;
            verts.Add(bottom); verts.Add(a); verts.Add(b);
            tris.Add(n); tris.Add(n + 1); tris.Add(n + 2);
        }
        var m = new Mesh { name = "Plumbob" };
        m.SetVertices(verts);
        m.SetTriangles(tris, 0);
        m.RecalculateNormals();
        m.RecalculateBounds();
        return m;
    }
}
