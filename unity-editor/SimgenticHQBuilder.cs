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
//   Debug: Select Latest Floor / Enter Selected Floor / Back to City   (Play mode)
//
// The scene also gets the floor interior (a Sims-style cutaway office from SimpleOfficeInteriors,
// 1 km east of the city), the HQ canvas (FloorCard, FloorHud, Fade), an EventSystem and the
// CityNavigator. In Play mode the editor feeds <repo>/.data/city-manifest.json to the tower.
#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem.UI;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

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

            var interior = BuildInterior(scene, new Vector3(1000f, 0f, 0f));
            var canvas = BuildCanvas();
            new GameObject("EventSystem", typeof(EventSystem), typeof(InputSystemUIInputModule));

            var cam = Camera.main;
            cam.transform.SetPositionAndRotation(new Vector3(-95f, 18f, -150f), Quaternion.identity);
            cam.transform.LookAt(new Vector3(0f, 62f, 0f));
            cam.fieldOfView = 42f;
            cam.farClipPlane = 2000f;

            var sun = Object.FindFirstObjectByType<Light>();
            if (sun != null) sun.transform.rotation = Quaternion.Euler(38f, -40f, 0f);

            var nav = hq.AddComponent<CityNavigator>();
            var navSo = new SerializedObject(nav);
            navSo.FindProperty("tower").objectReferenceValue = floors;
            navSo.FindProperty("interior").objectReferenceValue = interior;
            navSo.FindProperty("cam").objectReferenceValue = cam;
            navSo.FindProperty("uiRoot").objectReferenceValue = canvas;
            navSo.ApplyModifiedPropertiesWithoutUndo();

            // The host talks to Unity through BridgeReceiver in every scene.
            var bridgeAsset = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/Prefabs/BridgeReceiver.prefab");
            if (bridgeAsset != null) PrefabUtility.InstantiatePrefab(bridgeAsset, scene);
            else Debug.LogWarning("[Simgentic] Assets/Prefabs/BridgeReceiver.prefab not found; the web host can't reach this scene.");

            EditorSceneManager.SaveScene(scene, ScenePath);
            EnsureInBuild(ScenePath);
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

        // ---- Floor interior: Sims-style cutaway office, 20 m x 15 m on the kit's 5 m grid ------

        const string Kit = "Assets/SimpleOfficeInteriors/Prefabs/";

        static FloorInterior BuildInterior(Scene scene, Vector3 origin)
        {
            var root = new GameObject("FloorInterior");
            root.transform.position = origin;
            var t = root.transform;

            // Floor: tiles pivot at a corner and extend -x / +z from it.
            for (int x = 1; x <= 4; x++)
                for (int z = 0; z < 3; z++)
                    Place(scene, "SO_Floor_01", t, new Vector3(x * 5f, 0f, z * 5f), 0f);

            // Back wall (z = 15) with windows; the elevator alcove fills the last 5 m. Walls are
            // single-sided, so these turn 180 degrees to face into the room (pivot moves to the
            // segment's other end).
            for (int x = 0; x < 3; x++)
                Place(scene, "SO_Wall_Window", t, new Vector3(x * 5f, 0f, 15f), 180f);
            Place(scene, "SO_Wall_Elevator", t, new Vector3(20f, 0f, 15f), 0f, "Station_Elevator");
            // Left wall (x = 0), windows.
            for (int z = 0; z < 3; z++)
                Place(scene, "SO_Wall_Window", t, new Vector3(0f, 0f, z * 5f), 90f);
            Place(scene, "SO_Wall_CornerBlock", t, new Vector3(0f, 0f, 15f), 0f);
            // Cutaway: low dividers on the camera-facing sides.
            for (int i = 0; i < 4; i++) Place(scene, "SO_Wall_Divider", t, new Vector3(2.5f + i * 5f, 0f, 0f), 0f);
            for (int i = 0; i < 2; i++) Place(scene, "SO_Wall_Divider", t, new Vector3(20f, 0f, 2.5f + i * 5f), 90f);

            // Stations.
            Place(scene, "SO_DeskPreset_02", t, new Vector3(5.5f, 0f, 4.5f), 0f, "Station_Desk_1");
            Place(scene, "SO_DeskPreset_01", t, new Vector3(5.5f, 0f, 9.0f), 0f, "Station_Desk_2");
            Place(scene, "SO_DeskPreset_02", t, new Vector3(11.5f, 0f, 4.5f), 0f, "Station_Desk_3");
            Place(scene, "SO_DeskPreset_01", t, new Vector3(11.5f, 0f, 9.0f), 0f, "Station_Desk_4");
            Place(scene, "SO_Whiteboard", t, new Vector3(3.2f, 0f, 13.2f), 0f, "Station_Whiteboard");
            Place(scene, "SO_Rug_01", t, new Vector3(16.6f, 0f, 5.0f), 0f);
            Place(scene, "SO_TablePreset_01", t, new Vector3(16.6f, 0f, 5.0f), 0f, "Station_Review");
            Place(scene, "SO_Photocopier", t, new Vector3(17.6f, 0f, 1.6f), 0f, "Station_Outbox");
            Place(scene, "SO_WaterCooler_01", t, new Vector3(1.3f, 0f, 7.5f), 90f);
            Place(scene, "SO_Plant_01", t, new Vector3(1.2f, 0f, 1.2f), 0f);
            Place(scene, "SO_Plant_01", t, new Vector3(13.4f, 0f, 13.6f), 0f);

            // Wall sign (3D text), readable from the camera side (-z).
            var sign = new GameObject("FloorSign");
            sign.transform.SetParent(t, false);
            sign.transform.localPosition = new Vector3(8.6f, 3.45f, 14.80f);
            // A dark plate behind the text, so the sign reads over the windows.
            var plate = GameObject.CreatePrimitive(PrimitiveType.Cube);
            plate.name = "Plate";
            Object.DestroyImmediate(plate.GetComponent<BoxCollider>());
            plate.transform.SetParent(sign.transform, false);
            plate.transform.localPosition = new Vector3(0f, 0.05f, 0.06f);
            plate.transform.localScale = new Vector3(14.6f, 2.1f, 0.08f);
            plate.GetComponent<Renderer>().sharedMaterial =
                EnsureMaterial("SignPlate.mat", "Universal Render Pipeline/Unlit", new Color(0.09f, 0.10f, 0.13f));
            var title = Text3D("Title", sign.transform, new Vector3(0f, 0.5f, 0f), 13.6f, 7f, FontStyles.Bold, new Color(0.96f, 0.97f, 0.99f));
            var meta = Text3D("Meta", sign.transform, new Vector3(0f, -0.5f, 0f), 13.6f, 4.6f, FontStyles.Normal, new Color(0.72f, 0.76f, 0.82f));

            var pose = new GameObject("CameraPose").transform;
            pose.SetParent(t, false);
            pose.localPosition = new Vector3(10f, 17f, -8.5f);
            pose.localRotation = Quaternion.LookRotation(new Vector3(10f, 0f, 8f) - pose.localPosition, Vector3.up);

            var fi = root.AddComponent<FloorInterior>();
            var so = new SerializedObject(fi);
            so.FindProperty("signTitle").objectReferenceValue = title;
            so.FindProperty("signMeta").objectReferenceValue = meta;
            so.FindProperty("cameraPose").objectReferenceValue = pose;
            so.ApplyModifiedPropertiesWithoutUndo();
            return fi;
        }

        static GameObject Place(Scene scene, string prefab, Transform parent, Vector3 local, float yaw, string rename = null)
        {
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(Kit + prefab + ".prefab");
            if (asset == null) { Debug.LogWarning("[Simgentic] Missing kit prefab " + prefab); return null; }
            var go = (GameObject)PrefabUtility.InstantiatePrefab(asset, scene);
            go.transform.SetParent(parent, false);
            go.transform.localPosition = local;
            go.transform.localRotation = Quaternion.Euler(0f, yaw, 0f);
            if (rename != null) go.name = rename;
            return go;
        }

        static TextMeshPro Text3D(string name, Transform parent, Vector3 local, float width, float size, FontStyles style, Color color)
        {
            var go = new GameObject(name, typeof(RectTransform));
            go.transform.SetParent(parent, false);
            go.transform.localPosition = local;
            var tmp = go.AddComponent<TextMeshPro>();
            tmp.rectTransform.sizeDelta = new Vector2(width, size * 0.16f);
            tmp.fontSize = size;
            tmp.enableAutoSizing = true;
            tmp.fontSizeMin = size * 0.4f;
            tmp.fontSizeMax = size;
            tmp.fontStyle = style;
            tmp.color = color;
            tmp.alignment = TextAlignmentOptions.Center;
            tmp.textWrappingMode = TextWrappingModes.NoWrap;
            tmp.overflowMode = TextOverflowModes.Ellipsis;
            tmp.text = name == "Title" ? "Project" : "Floor";
            return tmp;
        }

        // ---- HQ canvas: FloorCard (city), FloorHud (inside a floor), Fade --------------------

        static readonly Color CardBg = new Color(0.07f, 0.08f, 0.11f, 0.94f);
        static readonly Color Ink = new Color(0.95f, 0.96f, 0.98f);
        static readonly Color Quiet = new Color(0.68f, 0.71f, 0.77f);
        static readonly Color Accent = new Color(0.30f, 0.85f, 1.00f);

        static RectTransform BuildCanvas()
        {
            var go = new GameObject("HQCanvas", typeof(RectTransform), typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
            go.layer = LayerMask.NameToLayer("UI");
            go.GetComponent<Canvas>().renderMode = RenderMode.ScreenSpaceOverlay;
            var scaler = go.GetComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1080f, 1920f); // phone-first
            scaler.matchWidthOrHeight = 0.5f;
            var root = (RectTransform)go.transform;

            var card = Panel("FloorCard", root, 0.03f, 0.02f, 0.97f, 0.17f, CardBg);
            Label("Title", card, "Project", 54f, Ink, FontStyles.Bold, 0.05f, 0.55f, 0.95f, 0.92f);
            Label("Meta", card, "Floor", 30f, Quiet, FontStyles.Normal, 0.05f, 0.30f, 0.95f, 0.55f);
            ButtonUI("EnterButton", card, "Enter floor", 0.62f, 0.07f, 0.95f, 0.30f, Accent, new Color(0.04f, 0.05f, 0.07f));

            var hud = Panel("FloorHud", root, 0.02f, 0.89f, 0.98f, 0.985f, CardBg);
            ButtonUI("BackButton", hud, "← City", 0.02f, 0.15f, 0.22f, 0.85f, new Color(1f, 1f, 1f, 0.12f), Ink);
            Label("Title", hud, "Project", 44f, Ink, FontStyles.Bold, 0.25f, 0.45f, 0.98f, 0.95f);
            Label("Meta", hud, "Floor", 24f, Quiet, FontStyles.Normal, 0.25f, 0.05f, 0.98f, 0.45f);

            var fade = Panel("Fade", root, 0f, 0f, 1f, 1f, new Color(0f, 0f, 0f, 0f));
            fade.GetComponent<Image>().raycastTarget = false;
            return root;
        }

        static RectTransform Panel(string name, Transform parent, float x0, float y0, float x1, float y1, Color bg)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Image));
            go.layer = LayerMask.NameToLayer("UI");
            go.transform.SetParent(parent, false);
            var rt = (RectTransform)go.transform;
            rt.anchorMin = new Vector2(x0, y0); rt.anchorMax = new Vector2(x1, y1);
            rt.offsetMin = rt.offsetMax = Vector2.zero;
            go.GetComponent<Image>().color = bg;
            return rt;
        }

        static TextMeshProUGUI Label(string name, Transform parent, string words, float size, Color color, FontStyles style, float x0, float y0, float x1, float y1)
        {
            var go = new GameObject(name, typeof(RectTransform));
            go.layer = LayerMask.NameToLayer("UI");
            go.transform.SetParent(parent, false);
            var rt = (RectTransform)go.transform;
            rt.anchorMin = new Vector2(x0, y0); rt.anchorMax = new Vector2(x1, y1);
            rt.offsetMin = rt.offsetMax = Vector2.zero;
            var t = go.AddComponent<TextMeshProUGUI>();
            t.text = words; t.fontSize = size; t.color = color; t.fontStyle = style;
            t.enableAutoSizing = true; t.fontSizeMin = size * 0.5f; t.fontSizeMax = size;
            t.alignment = TextAlignmentOptions.MidlineLeft;
            t.textWrappingMode = TextWrappingModes.NoWrap;
            t.overflowMode = TextOverflowModes.Ellipsis;
            t.raycastTarget = false;
            return t;
        }

        static void ButtonUI(string name, Transform parent, string words, float x0, float y0, float x1, float y1, Color bg, Color ink)
        {
            var rt = Panel(name, parent, x0, y0, x1, y1, bg);
            rt.gameObject.AddComponent<Button>().targetGraphic = rt.GetComponent<Image>();
            var l = Label("Label", rt, words, 34f, ink, FontStyles.Bold, 0f, 0f, 1f, 1f);
            l.alignment = TextAlignmentOptions.Center;
        }

        // ---- Play-mode helpers --------------------------------------------------------------

        [InitializeOnLoadMethod]
        static void HookPlayMode()
        {
            EditorApplication.playModeStateChanged += state =>
            {
                if (state != PlayModeStateChange.EnteredPlayMode) return;
                if (SceneManager.GetActiveScene().path != ScenePath) return;
                var floors = Object.FindFirstObjectByType<TowerFloors>();
                if (floors == null || !File.Exists(ManifestPath)) return;
                floors.ApplyManifestJson(File.ReadAllText(ManifestPath));
                Debug.Log("[Simgentic] Play mode: city manifest loaded from " + ManifestPath);
            };
        }

        static CityNavigator Nav()
        {
            var n = Application.isPlaying ? Object.FindFirstObjectByType<CityNavigator>() : null;
            if (n == null) Debug.LogError("[Simgentic] Enter Play mode in Simgentic_HQ first.");
            return n;
        }

        [MenuItem("Tools/Simgentic/HQ/Debug: Select Latest Floor", priority = 300)]
        static void DebugSelectLatest()
        {
            var n = Nav(); var t = Object.FindFirstObjectByType<TowerFloors>();
            if (n == null || t == null || t.Manifest == null) return;
            TowerFloors.Floor latest = null;
            foreach (var f in t.Manifest.tower.floors)
                if (latest == null || string.CompareOrdinal(f.updatedAt, latest.updatedAt) > 0) latest = f;
            n.SelectFloor(latest.floor);
            Debug.Log($"[Simgentic] Selected floor {latest.floor}");
        }

        [MenuItem("Tools/Simgentic/HQ/Debug: Enter Selected Floor", priority = 301)]
        static void DebugEnter() { var n = Nav(); if (n != null) n.EnterFloor(n.SelectedFloor); }

        [MenuItem("Tools/Simgentic/HQ/Debug: Back to City", priority = 302)]
        static void DebugBack() { var n = Nav(); if (n != null) n.ExitToCity(); }

        // Adds the scene to Build Settings after the existing scenes (the live app's scene stays first).
        static void EnsureInBuild(string path)
        {
            var list = new System.Collections.Generic.List<EditorBuildSettingsScene>(EditorBuildSettings.scenes);
            if (list.Exists(x => x.path == path)) return;
            list.Add(new EditorBuildSettingsScene(path, true));
            EditorBuildSettings.scenes = list.ToArray();
            AssetDatabase.SaveAssets(); // persist ProjectSettings/EditorBuildSettings.asset
            Debug.Log("[Simgentic] Added " + path + " to Build Settings.");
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
