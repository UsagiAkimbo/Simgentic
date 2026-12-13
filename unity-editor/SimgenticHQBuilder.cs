// SimgenticHQBuilder.cs — builds the Stage 1 HQ preview scene and renders it. Editor-only.
//
// Menu: Tools ▸ Simgentic ▸ HQ
//   Build HQ Preview Scene   Creates Assets/Scenes/Simgentic_HQ.unity: the Projects tower
//                            (MobileCity "building l 4") with TowerFloors, a few neighbours and a
//                            skyline, a ground plane, light and camera. Refuses if the open scene
//                            has unsaved changes.
//   Load Manifest Preview    Feeds <repo>/.data/city-manifest.json to TowerFloors in edit mode.
//                            The bands are DontSave, so no project names are written to the scene.
//   Render HQ Preview        Renders the scene camera to Logs/SimgenticPreview/hq_preview.png.
#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Simgentic.EditorTools
{
    public static class SimgenticHQBuilder
    {
        const string ScenePath = "Assets/Scenes/Simgentic_HQ.unity";
        const string MatDir = "Assets/Materials/Simgentic";
        const string Buildings = "Assets/MobileCity/Prefab/buildings/";
        const string TowerPrefab = Buildings + "skyscraper/building l 4.prefab";

        static string ManifestPath => Path.Combine(SimgenticWebGLBuild.RepoPath, ".data", "city-manifest.json");
        static string PreviewDir => Path.Combine(Path.GetDirectoryName(Application.dataPath), "Logs", "SimgenticPreview");

        // Neighbours: prefab, x, z, yaw. Kept off the camera's line to the tower.
        static readonly (string prefab, float x, float z, float yaw)[] Neighbours =
        {
            ("resident_office/building g 1.prefab",  48f,  -6f,   0f),
            ("resident_office/building h 1.prefab", -46f,   4f,  90f),
            ("resident_office/building e 1.prefab",  44f,  42f, 180f),
            ("resident_office/building h 5.prefab", -44f,  46f, 270f),
            ("resident_office/building g 5.prefab",   2f,  58f,   0f),
            ("skyscraper/building l 8.prefab",      110f, 140f,   0f),
            ("skyscraper/building sf.prefab",       -95f, 170f,   0f),
            ("skyscraper/building l 11.prefab",      20f, 210f,   0f),
        };

        [MenuItem("Tools/Simgentic/HQ/Build HQ Preview Scene", priority = 200)]
        public static void BuildScene()
        {
            for (int i = 0; i < SceneManager.sceneCount; i++)
            {
                if (SceneManager.GetSceneAt(i).isDirty)
                {
                    Debug.LogError("[Simgentic] Open scene has unsaved changes; save it first. HQ scene not built.");
                    return;
                }
            }

            var bandMat = EnsureMaterial("FloorBand.mat", "Universal Render Pipeline/Unlit", Color.white);
            var groundMat = EnsureMaterial("Ground.mat", "Universal Render Pipeline/Lit", new Color(0.36f, 0.38f, 0.40f));

            var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);

            var ground = GameObject.CreatePrimitive(PrimitiveType.Plane);
            ground.name = "Ground";
            ground.transform.localScale = new Vector3(60f, 1f, 60f);
            ground.GetComponent<Renderer>().sharedMaterial = groundMat;

            var hq = new GameObject("ProjectsTower");
            var towerAsset = AssetDatabase.LoadAssetAtPath<GameObject>(TowerPrefab);
            if (towerAsset == null) { Debug.LogError("[Simgentic] Missing " + TowerPrefab); return; }
            var tower = (GameObject)PrefabUtility.InstantiatePrefab(towerAsset, scene);
            tower.transform.SetParent(hq.transform, false);
            // MobileCity prefabs keep their demo-city positions (~750 m away); zero them.
            tower.transform.localPosition = Vector3.zero;
            tower.transform.localRotation = Quaternion.identity;
            var floors = hq.AddComponent<TowerFloors>();
            var so = new SerializedObject(floors);
            so.FindProperty("bandMaterial").objectReferenceValue = bandMat;
            so.ApplyModifiedPropertiesWithoutUndo();

            var city = new GameObject("CityBlock");
            foreach (var n in Neighbours)
            {
                var asset = AssetDatabase.LoadAssetAtPath<GameObject>(Buildings + n.prefab);
                if (asset == null) { Debug.LogWarning("[Simgentic] Missing neighbour " + n.prefab); continue; }
                var go = (GameObject)PrefabUtility.InstantiatePrefab(asset, scene);
                go.transform.SetParent(city.transform, false);
                go.transform.SetPositionAndRotation(new Vector3(n.x, 0f, n.z), Quaternion.Euler(0f, n.yaw, 0f));
            }

            var cam = Camera.main;
            cam.transform.SetPositionAndRotation(new Vector3(-95f, 18f, -150f), Quaternion.identity);
            cam.transform.LookAt(new Vector3(0f, 62f, 0f));
            cam.fieldOfView = 42f;
            cam.farClipPlane = 2000f;

            var sun = Object.FindFirstObjectByType<Light>();
            if (sun != null) sun.transform.rotation = Quaternion.Euler(38f, -40f, 0f);

            EditorSceneManager.SaveScene(scene, ScenePath);
            Debug.Log("[Simgentic] Built " + ScenePath);
            LoadManifestPreview();
        }

        [MenuItem("Tools/Simgentic/HQ/Load Manifest Preview", priority = 210)]
        public static void LoadManifestPreview()
        {
            var floors = Object.FindFirstObjectByType<TowerFloors>();
            if (floors == null) { Debug.LogError("[Simgentic] No TowerFloors in the open scene."); return; }
            if (!File.Exists(ManifestPath))
            {
                Debug.LogError("[Simgentic] No manifest at " + ManifestPath + ". Run: node scripts/import-claude-export.mjs");
                return;
            }
            floors.ApplyManifestJson(File.ReadAllText(ManifestPath));
            // Highlight the most recently updated project, to preview the selected state.
            TowerFloors.Floor latest = null;
            foreach (var f in floors.Manifest.tower.floors)
                if (latest == null || string.CompareOrdinal(f.updatedAt, latest.updatedAt) > 0) latest = f;
            if (latest != null) floors.SelectFloor(latest.floor);
            Debug.Log($"[Simgentic] Manifest preview loaded: {floors.FloorCount} floors, selected floor {latest?.floor}");
        }

        [MenuItem("Tools/Simgentic/HQ/Render HQ Preview", priority = 220)]
        public static void RenderPreview()
        {
            var cam = Camera.main;
            if (cam == null) { Debug.LogError("[Simgentic] No main camera."); return; }
            Directory.CreateDirectory(PreviewDir);
            var rt = new RenderTexture(1600, 1000, 24, RenderTextureFormat.ARGB32) { antiAliasing = 4 };
            var prev = cam.targetTexture;
            cam.targetTexture = rt;
            cam.Render();
            cam.targetTexture = prev;
            var was = RenderTexture.active;
            RenderTexture.active = rt;
            var tex = new Texture2D(rt.width, rt.height, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, rt.width, rt.height), 0, 0);
            tex.Apply();
            RenderTexture.active = was;
            string file = Path.Combine(PreviewDir, "hq_preview.png");
            File.WriteAllBytes(file, tex.EncodeToPNG());
            Object.DestroyImmediate(tex);
            rt.Release();
            Object.DestroyImmediate(rt);
            Debug.Log("[Simgentic] Rendered " + file);
        }

        static Material EnsureMaterial(string file, string shader, Color color)
        {
            Directory.CreateDirectory(MatDir);
            string p = MatDir + "/" + file;
            var mat = AssetDatabase.LoadAssetAtPath<Material>(p);
            if (mat != null) return mat;
            mat = new Material(Shader.Find(shader)) { name = Path.GetFileNameWithoutExtension(file) };
            mat.SetColor("_BaseColor", color);
            AssetDatabase.CreateAsset(mat, p);
            return mat;
        }
    }
}
#endif
