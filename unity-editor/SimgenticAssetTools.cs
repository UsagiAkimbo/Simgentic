// SimgenticAssetTools.cs — small asset utilities for Simgentic. Editor-only.
//
// Menu: Tools ▸ Simgentic ▸ Assets
//   Convert MobileCity Material to URP   MobileCity ships one material on the built-in Standard
//                                        shader (pink under URP). Switches it to URP Simple Lit and
//                                        carries the texture and color over. Idempotent.
//   Export Prefab Previews               Renders every prefab in the folders listed in
//                                        Logs/SimgenticPreview/request.txt (one Assets/... path per
//                                        line) to Logs/SimgenticPreview/<folder>__<prefab>.png and
//                                        writes index.tsv with each prefab's world-space size (m).
#if UNITY_EDITOR
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace Simgentic.EditorTools
{
    public static class SimgenticAssetTools
    {
        const string MobileCityMaterial = "Assets/MobileCity/Materials/MobileCityMaterial.mat";
        static string ProjectRoot => Path.GetDirectoryName(Application.dataPath);
        static string PreviewDir => Path.Combine(ProjectRoot, "Logs", "SimgenticPreview");

        [MenuItem("Tools/Simgentic/Assets/Convert MobileCity Material to URP", priority = 100)]
        public static void ConvertMobileCityMaterial()
        {
            var mat = AssetDatabase.LoadAssetAtPath<Material>(MobileCityMaterial);
            if (mat == null) { Debug.LogError("[Simgentic] Not found: " + MobileCityMaterial); return; }
            if (mat.shader != null && mat.shader.name.StartsWith("Universal Render Pipeline"))
            {
                Debug.Log($"[Simgentic] MobileCity material already uses {mat.shader.name}.");
                return;
            }
            var tex = mat.HasProperty("_MainTex") ? mat.GetTexture("_MainTex") : null;
            var col = mat.HasProperty("_Color") ? mat.GetColor("_Color") : Color.white;
            var urp = Shader.Find("Universal Render Pipeline/Simple Lit"); // cheap: mobile-first
            if (urp == null) { Debug.LogError("[Simgentic] URP Simple Lit shader not found."); return; }
            Undo.RecordObject(mat, "Convert MobileCity material to URP");
            mat.shader = urp;
            if (tex != null) mat.SetTexture("_BaseMap", tex);
            mat.SetColor("_BaseColor", col);
            EditorUtility.SetDirty(mat);
            AssetDatabase.SaveAssets();
            Debug.Log($"[Simgentic] MobileCity material now uses {urp.name} (texture {(tex ? tex.name : "none")}).");
        }

        // Asset packs whose materials use the built-in Standard shader (pink under URP).
        static readonly string[] StandardShaderPacks =
        {
            "Assets/MobileCity", "Assets/SimpleOfficeInteriors", "Assets/BizulkaProduction",
        };

        [MenuItem("Tools/Simgentic/Assets/Convert Standard Materials to URP", priority = 101)]
        public static void ConvertStandardMaterials()
        {
            var simpleLit = Shader.Find("Universal Render Pipeline/Simple Lit");
            if (simpleLit == null) { Debug.LogError("[Simgentic] URP Simple Lit shader not found."); return; }
            int converted = 0, skipped = 0;
            foreach (var guid in AssetDatabase.FindAssets("t:Material", StandardShaderPacks))
            {
                string path = AssetDatabase.GUIDToAssetPath(guid);
                var mat = AssetDatabase.LoadAssetAtPath<Material>(path);
                if (mat == null || mat.shader == null) continue;
                string sh = mat.shader.name;
                if (sh != "Standard" && sh != "Standard (Specular setup)" && sh != "Legacy Shaders/Diffuse") { skipped++; continue; }
                var tex = mat.HasProperty("_MainTex") ? mat.GetTexture("_MainTex") : null;
                var col = mat.HasProperty("_Color") ? mat.GetColor("_Color") : Color.white;
                Undo.RecordObject(mat, "Convert material to URP");
                mat.shader = simpleLit;
                if (tex != null) mat.SetTexture("_BaseMap", tex);
                mat.SetColor("_BaseColor", col);
                EditorUtility.SetDirty(mat);
                converted++;
                Debug.Log($"[Simgentic] {path}: {sh} -> {simpleLit.name}");
            }
            AssetDatabase.SaveAssets();
            Debug.Log($"[Simgentic] Converted {converted} Standard material(s) to URP Simple Lit; {skipped} already non-Standard.");
        }

        [MenuItem("Tools/Simgentic/Assets/Export Prefab Previews", priority = 110)]
        public static void ExportPrefabPreviews()
        {
            string reqPath = Path.Combine(PreviewDir, "request.txt");
            if (!File.Exists(reqPath)) { Debug.LogError("[Simgentic] Missing " + reqPath); return; }
            var index = new StringBuilder("file\tprefab\twidth_m\theight_m\tdepth_m\tcenter_x\tcenter_y\tcenter_z\n");
            var pru = new PreviewRenderUtility();
            try
            {
                var cam = pru.camera;
                cam.fieldOfView = 30f;
                cam.nearClipPlane = 0.1f;
                cam.farClipPlane = 10000f;
                cam.clearFlags = CameraClearFlags.SolidColor;
                cam.backgroundColor = new Color(0.62f, 0.68f, 0.74f);
                pru.lights[0].intensity = 1.3f;
                pru.lights[0].transform.rotation = Quaternion.Euler(45f, -35f, 0f);
                pru.ambientColor = new Color(0.45f, 0.45f, 0.5f);
                int count = 0;

                foreach (var line in File.ReadAllLines(reqPath))
                {
                    string folder = line.Trim();
                    if (folder.Length == 0 || !AssetDatabase.IsValidFolder(folder)) continue;
                    string tag = Path.GetFileName(folder).Replace(' ', '_');
                    foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { folder }))
                    {
                        string path = AssetDatabase.GUIDToAssetPath(guid);
                        var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                        if (prefab == null) continue;
                        var go = pru.InstantiatePrefabInScene(prefab);
                        var pivot = go.transform.position;
                        var rends = go.GetComponentsInChildren<Renderer>();
                        if (rends.Length == 0) { Object.DestroyImmediate(go); continue; }
                        var b = rends[0].bounds;
                        foreach (var r in rends) b.Encapsulate(r.bounds);

                        float radius = b.extents.magnitude;
                        float dist = radius / Mathf.Sin(cam.fieldOfView * 0.5f * Mathf.Deg2Rad) * 1.05f;
                        var dir = new Vector3(1f, 0.55f, -1f).normalized;
                        cam.transform.position = b.center + dir * dist;
                        cam.transform.LookAt(b.center);

                        pru.BeginStaticPreview(new Rect(0, 0, 320, 320));
                        pru.Render(true);
                        var tex = pru.EndStaticPreview();
                        string file = $"{tag}__{prefab.name.Replace(' ', '_')}.png";
                        File.WriteAllBytes(Path.Combine(PreviewDir, file), tex.EncodeToPNG());
                        Object.DestroyImmediate(tex);
                        Object.DestroyImmediate(go);
                        index.Append($"{file}\t{path}\t{b.size.x:F2}\t{b.size.y:F2}\t{b.size.z:F2}\t{b.center.x - pivot.x:F2}\t{b.center.y - pivot.y:F2}\t{b.center.z - pivot.z:F2}\n");
                        count++;
                    }
                }
                File.WriteAllText(Path.Combine(PreviewDir, "index.tsv"), index.ToString());
                Debug.Log($"[Simgentic] Exported {count} prefab previews to {PreviewDir}");
            }
            finally { pru.Cleanup(); }
        }

        // Writes Logs/SimgenticPreview/profile.tsv for the prefab path in profile_request.txt:
        // for every 2 m height slice, the horizontal extent of the mesh vertices in that slice
        // (prefab-root space). Used to fit floor bands to a building's shaft.
        [MenuItem("Tools/Simgentic/Assets/Export Mesh Profile", priority = 120)]
        public static void ExportMeshProfile()
        {
            string req = Path.Combine(PreviewDir, "profile_request.txt");
            if (!File.Exists(req)) { Debug.LogError("[Simgentic] Missing " + req); return; }
            var lines = File.ReadAllLines(req);
            string prefabPath = lines.Length > 0 ? lines[0].Trim() : "";
            // Optional second line: slice height in metres (default 2).
            float step = lines.Length > 1 && float.TryParse(lines[1].Trim(), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var st) && st > 0f ? st : 2f;
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            if (prefab == null) { Debug.LogError("[Simgentic] Not a prefab: " + prefabPath); return; }
            var slices = new System.Collections.Generic.SortedDictionary<int, Vector4>(); // minX,maxX,minZ,maxZ
            var root = prefab.transform;
            foreach (var mf in prefab.GetComponentsInChildren<MeshFilter>())
            {
                if (mf.sharedMesh == null) continue;
                var m = root.worldToLocalMatrix * mf.transform.localToWorldMatrix;
                foreach (var v0 in mf.sharedMesh.vertices)
                {
                    var v = m.MultiplyPoint3x4(v0);
                    int k = Mathf.FloorToInt(v.y / step);
                    if (!slices.TryGetValue(k, out var e)) e = new Vector4(v.x, v.x, v.z, v.z);
                    slices[k] = new Vector4(Mathf.Min(e.x, v.x), Mathf.Max(e.y, v.x), Mathf.Min(e.z, v.z), Mathf.Max(e.w, v.z));
                }
            }
            var sb = new StringBuilder("y_from\tmin_x\tmax_x\tmin_z\tmax_z\n");
            foreach (var kv in slices)
                sb.Append($"{kv.Key * step:F2}\t{kv.Value.x:F2}\t{kv.Value.y:F2}\t{kv.Value.z:F2}\t{kv.Value.w:F2}\n");
            File.WriteAllText(Path.Combine(PreviewDir, "profile.tsv"), sb.ToString());
            Debug.Log($"[Simgentic] Mesh profile of {prefab.name}: {slices.Count} slices");
        }
    }
}
#endif
