// SimgenticSimsBuilder.cs — the Sims layer of the HQ scene. Editor-only; part of SimgenticHQBuilder.
//
// Called by Build HQ Preview Scene:
//   EnsureSimAssets   Turns on looping for the Mixamo clips in Assets/Animations, generates a
//                     humanoid walk cycle (Assets/Animations/Simgentic/SimWalk.anim) from the Idle
//                     pose, and builds the Sims animator (SimgenticSim.controller, one state per
//                     clip, crossfaded by name from SimAgent) and the plumbob material.
//   BuildCommerce     The Commerce district: a two-lane street of MobileCity shops east of the
//                     tower (venues from templates/venues.json), venue signs, a fountain plaza,
//                     and the CommerceDistrict component that spawns coworker Sims at runtime.
//   BuildSimsCanvas   The HQ canvas with the Sims 4-style HUD (see SimsHud.cs for the layout).
//
// Menu: Tools ▸ Simgentic ▸ HQ ▸ Rebuild Sim Animation Assets (regenerates walk + controller).
#if UNITY_EDITOR
using System.Collections.Generic;
using System.IO;
using System.Linq;
using TMPro;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

namespace Simgentic.EditorTools
{
    public static partial class SimgenticHQBuilder
    {
        const string AnimDir = "Assets/Animations";
        const string SimAnimDir = "Assets/Animations/Simgentic";
        const string SimControllerPath = SimAnimDir + "/SimgenticSim.controller";
        const string WalkClipPath = SimAnimDir + "/SimWalk.anim";
        static readonly string[] LoopingClips = { "Idle", "Talking", "Thinking", "Weight Shift", "Looking Around", "Looking Behind" };
        static readonly string[] OneShotClips = { "Victory", "Disappointed" };

        static RuntimeAnimatorController simController;

        // ---- Animation assets ---------------------------------------------------------------------

        [MenuItem("Tools/Simgentic/HQ/Rebuild Sim Animation Assets", priority = 230)]
        static void RebuildSimAssets()
        {
            AssetDatabase.DeleteAsset(SimControllerPath);
            AssetDatabase.DeleteAsset(WalkClipPath);
            simController = null;
            EnsureSimAssets();
        }

        static RuntimeAnimatorController EnsureSimAssets()
        {
            if (simController != null) return simController;
            Directory.CreateDirectory(SimAnimDir);

            // 1. Looping on the clips Sims idle in.
            foreach (var name in LoopingClips.Concat(OneShotClips))
            {
                string fbx = $"{AnimDir}/{name}.fbx";
                if (!(AssetImporter.GetAtPath(fbx) is ModelImporter mi)) { Debug.LogWarning("[Simgentic] Missing clip " + fbx); continue; }
                bool loop = LoopingClips.Contains(name);
                var clips = mi.clipAnimations.Length > 0 ? mi.clipAnimations : mi.defaultClipAnimations;
                bool changed = false;
                foreach (var c in clips)
                {
                    if (c.loopTime == loop && (!loop || c.lockRootHeightY)) continue;
                    c.loopTime = loop;
                    c.lockRootRotation = true; c.lockRootHeightY = true; c.lockRootPositionXZ = true;
                    c.keepOriginalOrientation = true; c.keepOriginalPositionY = true; c.keepOriginalPositionXZ = true;
                    changed = true;
                }
                if (changed) { mi.clipAnimations = clips; mi.SaveAndReimport(); }
            }

            // 2. Walk cycle, from the Idle pose.
            var walk = AssetDatabase.LoadAssetAtPath<AnimationClip>(WalkClipPath);
            if (walk == null)
            {
                var idle = LoadClip("Idle");
                if (idle != null)
                {
                    walk = BuildWalk(idle);
                    AssetDatabase.CreateAsset(walk, WalkClipPath);
                }
            }

            // 3. Controller: a state per clip, named after it.
            var ctrl = AssetDatabase.LoadAssetAtPath<AnimatorController>(SimControllerPath);
            if (ctrl == null)
            {
                ctrl = AnimatorController.CreateAnimatorControllerAtPath(SimControllerPath);
                var sm = ctrl.layers[0].stateMachine;
                foreach (var name in LoopingClips.Concat(OneShotClips))
                {
                    var clip = LoadClip(name);
                    if (clip == null) continue;
                    var st = sm.AddState(name);
                    st.motion = clip;
                    if (name == "Idle") sm.defaultState = st;
                }
                if (walk != null) sm.AddState("Walk").motion = walk;
                EditorUtility.SetDirty(ctrl);
            }
            AssetDatabase.SaveAssets();
            simController = ctrl;
            return ctrl;
        }

        static AnimationClip LoadClip(string name) =>
            AssetDatabase.LoadAllAssetsAtPath($"{AnimDir}/{name}.fbx").OfType<AnimationClip>().FirstOrDefault(c => !c.name.StartsWith("__preview__"));

        // A one-second humanoid walk cycle built from muscle curves: every muscle starts from the
        // Idle pose, then legs, knees, feet, arms and spine swing on a sine. Root motion stays flat;
        // SimAgent moves the Sim. Good enough for stick figures; swap in a Mixamo walk any time
        // (name it Walk.fbx in Assets/Animations and point the Walk state at it).
        static AnimationClip BuildWalk(AnimationClip idle)
        {
            var baseValues = new Dictionary<string, float>();
            foreach (var b in AnimationUtility.GetCurveBindings(idle))
            {
                if (b.type != typeof(Animator)) continue;
                var curve = AnimationUtility.GetEditorCurve(idle, b);
                if (curve != null && curve.length > 0) baseValues[b.propertyName] = curve.Evaluate(0f);
            }
            float Base(string k, float d = 0f) => baseValues.TryGetValue(k, out var v) ? v : d;

            const float T = 1.0f; const int Keys = 24;
            var swing = new Dictionary<string, System.Func<float, float>>
            {
                ["Left Upper Leg Front-Back"] = p => 0.55f * Mathf.Sin(p),
                ["Right Upper Leg Front-Back"] = p => -0.55f * Mathf.Sin(p),
                ["Left Lower Leg Stretch"] = p => -0.75f * Mathf.Max(0f, Mathf.Cos(p)),
                ["Right Lower Leg Stretch"] = p => -0.75f * Mathf.Max(0f, -Mathf.Cos(p)),
                ["Left Foot Up-Down"] = p => 0.25f * Mathf.Sin(p),
                ["Right Foot Up-Down"] = p => -0.25f * Mathf.Sin(p),
                ["Left Arm Front-Back"] = p => -0.45f * Mathf.Sin(p),
                ["Right Arm Front-Back"] = p => 0.45f * Mathf.Sin(p),
                ["Left Forearm Stretch"] = p => -0.2f,
                ["Right Forearm Stretch"] = p => -0.2f,
                ["Spine Twist Left-Right"] = p => 0.08f * Mathf.Sin(p),
                ["Chest Twist Left-Right"] = p => -0.06f * Mathf.Sin(p),
                ["RootT.y"] = p => 0.015f * Mathf.Cos(2f * p),
            };
            var names = new HashSet<string>(baseValues.Keys);
            foreach (var k in swing.Keys) names.Add(k);

            var clip = new AnimationClip { name = "SimWalk", frameRate = 30f };
            foreach (var name in names)
            {
                var curve = new AnimationCurve();
                swing.TryGetValue(name, out var f);
                int n = f == null ? 2 : Keys + 1;
                for (int i = 0; i < n; i++)
                {
                    float t = f == null ? i * T : i * T / Keys;
                    float v = Base(name, name == "RootQ.w" ? 1f : 0f) + (f != null ? f(t / T * Mathf.PI * 2f) : 0f);
                    curve.AddKey(new Keyframe(t, v));
                }
                for (int i = 0; i < curve.length; i++) AnimationUtility.SetKeyLeftTangentMode(curve, i, AnimationUtility.TangentMode.ClampedAuto);
                AnimationUtility.SetEditorCurve(clip, EditorCurveBinding.FloatCurve("", typeof(Animator), name), curve);
            }
            var settings = AnimationUtility.GetAnimationClipSettings(clip);
            settings.loopTime = true;
            settings.keepOriginalOrientation = true; settings.keepOriginalPositionY = true; settings.keepOriginalPositionXZ = true;
            settings.loopBlendOrientation = true; settings.loopBlendPositionY = true; settings.loopBlendPositionXZ = true;
            AnimationUtility.SetAnimationClipSettings(clip, settings);
            return clip;
        }

        // ---- Commerce district ---------------------------------------------------------------------

        const string City = "Assets/MobileCity/Prefab/";
        const float StreetZ = -30f;          // road centre line (runs along x)
        const float NorthFront = -17.5f;     // shop fronts on the north side (road tiles are 25 m across)
        const float SouthFront = -42.5f;
        const float StreetMinX = 110f, StreetMaxX = 255f;
        static readonly Vector3 PlazaCentre = new Vector3(270f, 0f, -30f);

        // id, prefab (under buildings/ or park/), width (x), depth (z), north side
        static readonly (string id, string prefab, float w, float d, bool north)[] Venues =
        {
            ("cafe",        "buildings/shop/shop 1", 15.80f, 12.02f, true),
            ("bookstore",   "buildings/shop/shop 2", 15.80f, 12.02f, true),
            ("electronics", "buildings/shop/shop 3", 15.80f, 12.06f, true),
            ("arcade",      "buildings/shop/shop 7", 11.04f, 11.54f, true),
            ("gallery",     "buildings/shop/shop 6", 15.80f, 11.97f, true),
            ("studio",      "buildings/shop/shop 5", 11.12f, 12.06f, true),
            ("workshop",    "buildings/shop/shop 4", 11.09f, 12.06f, true),
            ("market",      "buildings/shop/mall b", 25.17f, 15.19f, true),
        };

        static CommerceDistrict BuildCommerce(Scene scene, TowerFloors floors, RuntimeAnimatorController ctrl)
        {
            var root = new GameObject("CommerceDistrict");
            var street = new GameObject("Street"); street.transform.SetParent(root.transform, false);
            for (float x = StreetMinX + 2.5f; x < StreetMaxX; x += 5f)
            {
                bool cross = Mathf.Abs(x - 167.5f) < 0.1f || Mathf.Abs(x - 117.5f) < 0.1f;
                PlaceCity(scene, cross ? "street/2 lanes/road cross" : "street/2 lanes/road 1", street.transform, new Vector3(x, 0f, StreetZ), 90f);
            }

            var anchors = new List<CommerceDistrict.VenueAnchor>();
            float north = 118f, south = 126f;
            foreach (var v in Venues)
            {
                float cx;
                if (v.north) { cx = north + v.w * 0.5f; north += v.w + 1.6f; }
                else { cx = south + v.w * 0.5f; south += v.w + 8f; }
                float front = v.north ? NorthFront : SouthFront;
                float cz = v.north ? front + v.d * 0.5f : front - v.d * 0.5f;
                var shop = PlaceCity(scene, v.prefab, root.transform, new Vector3(cx, 0f, cz), v.north ? 0f : 180f);
                if (shop != null) shop.name = "Venue_" + v.id;
                var door = new GameObject("Door_" + v.id).transform;
                door.SetParent(root.transform, false);
                door.position = new Vector3(cx, 0f, front);
                var (sign, meta) = VenueSign(root.transform, new Vector3(cx, 8.2f, front + (v.north ? -2.2f : 2.2f)), v.north ? 0f : 180f, Mathf.Min(v.w - 1f, 13f));
                anchors.Add(new CommerceDistrict.VenueAnchor { id = v.id, door = door, halfWidth = v.w * 0.5f, sign = sign, signMeta = meta });
            }

            // Fountain plaza at the street's east end.
            var plaza = new GameObject("Plaza"); plaza.transform.SetParent(root.transform, false);
            for (float x = StreetMaxX + 2.5f; x < StreetMaxX + 30f; x += 5f)
                for (float z = StreetZ - 12.5f; z < StreetZ + 12.5f; z += 5f)
                    PlaceCity(scene, "park/dryland/square park grass 1x1", plaza.transform, new Vector3(x, 0f, z), 0f);
            PlaceCity(scene, "park/water/fountain 1", plaza.transform, PlazaCentre, 0f);
            PlaceCity(scene, "park/dryland/bench 1", plaza.transform, PlazaCentre + new Vector3(-10f, 0f, 9f), 90f);
            PlaceCity(scene, "park/dryland/bench 1", plaza.transform, PlazaCentre + new Vector3(10f, 0f, -9f), -90f);
            PlaceCity(scene, "park/dryland/bench 2", plaza.transform, PlazaCentre + new Vector3(10f, 0f, 9f), 0f);
            foreach (var c in new[] { new Vector3(-12f, 0f, -11f), new Vector3(12f, 0f, 11f), new Vector3(-12f, 0f, 11f), new Vector3(12f, 0f, -11f) })
                PlaceCity(scene, "park/dryland/tree 2", plaza.transform, PlazaCentre + c, 0f);
            var plazaDoor = new GameObject("Door_plaza").transform;
            plazaDoor.SetParent(root.transform, false);
            plazaDoor.position = PlazaCentre;
            var (psign, pmeta) = VenueSign(root.transform, PlazaCentre + new Vector3(0f, 6.5f, -14f), 0f, 11f);
            anchors.Add(new CommerceDistrict.VenueAnchor { id = "plaza", door = plazaDoor, halfWidth = 10f, sign = psign, signMeta = pmeta, plaza = true });

            var pivot = new GameObject("CameraPivot").transform;
            pivot.SetParent(root.transform, false);
            pivot.position = new Vector3(185f, 3f, NorthFront - 5f);

            var district = root.AddComponent<CommerceDistrict>();
            var so = new SerializedObject(district);
            so.FindProperty("tower").objectReferenceValue = floors;
            so.FindProperty("northLaneZ").floatValue = NorthFront - 2.6f;
            so.FindProperty("southLaneZ").floatValue = SouthFront + 2.6f;
            so.FindProperty("laneMinX").floatValue = StreetMinX + 2f;
            so.FindProperty("laneMaxX").floatValue = StreetMaxX - 1f;
            so.FindProperty("plazaCenter").objectReferenceValue = plazaDoor;
            so.FindProperty("plazaRadius").floatValue = 7.5f;
            so.FindProperty("cameraPivot").objectReferenceValue = pivot;
            so.FindProperty("simPrefab").objectReferenceValue = AssetDatabase.LoadAssetAtPath<GameObject>(StickmanPrefab);
            so.FindProperty("simController").objectReferenceValue = ctrl;
            so.FindProperty("simScale").floatValue = 1.9f;
            var arr = so.FindProperty("venues");
            arr.arraySize = anchors.Count;
            for (int i = 0; i < anchors.Count; i++)
            {
                var e = arr.GetArrayElementAtIndex(i);
                e.FindPropertyRelative("id").stringValue = anchors[i].id;
                e.FindPropertyRelative("door").objectReferenceValue = anchors[i].door;
                e.FindPropertyRelative("halfWidth").floatValue = anchors[i].halfWidth;
                e.FindPropertyRelative("sign").objectReferenceValue = anchors[i].sign;
                e.FindPropertyRelative("signMeta").objectReferenceValue = anchors[i].signMeta;
                e.FindPropertyRelative("plaza").boolValue = anchors[i].plaza;
            }
            so.ApplyModifiedPropertiesWithoutUndo();
            return district;
        }

        static GameObject PlaceCity(Scene scene, string prefab, Transform parent, Vector3 world, float yaw)
        {
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(City + prefab + ".prefab");
            if (asset == null) { Debug.LogWarning("[Simgentic] Missing city prefab " + prefab); return null; }
            var go = (GameObject)PrefabUtility.InstantiatePrefab(asset, scene);
            go.transform.SetParent(parent, false);
            // MobileCity prefabs keep their demo-city positions; place explicitly.
            go.transform.SetPositionAndRotation(world, Quaternion.Euler(0f, yaw, 0f));
            return go;
        }

        static (TMP_Text title, TMP_Text meta) VenueSign(Transform parent, Vector3 world, float yaw, float width)
        {
            var sign = new GameObject("VenueSign");
            sign.transform.SetParent(parent, false);
            sign.transform.SetPositionAndRotation(world, Quaternion.Euler(0f, yaw, 0f));
            var plate = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Object.DestroyImmediate(plate.GetComponent<BoxCollider>());
            plate.name = "Plate";
            plate.transform.SetParent(sign.transform, false);
            plate.transform.localPosition = new Vector3(0f, -0.35f, 0.06f);
            plate.transform.localScale = new Vector3(width, 2.3f, 0.1f);
            plate.GetComponent<Renderer>().sharedMaterial =
                EnsureMaterial("SignPlate.mat", "Universal Render Pipeline/Unlit", new Color(0.09f, 0.10f, 0.13f));
            var title = Text3D("Title", sign.transform, new Vector3(0f, 0.15f, 0f), width - 0.6f, 9f, FontStyles.Bold, new Color(0.97f, 0.97f, 0.99f));
            title.text = "Venue";
            var meta = Text3D("Meta", sign.transform, new Vector3(0f, -1.0f, 0f), width - 0.6f, 5f, FontStyles.Normal, new Color(0.70f, 0.74f, 0.80f));
            meta.text = "";
            return (title, meta);
        }

        // ---- Sims HUD canvas --------------------------------------------------------------------------

        static readonly Color HudBg = new Color(0.07f, 0.08f, 0.11f, 0.92f);
        static readonly Color HudLine = new Color(1f, 1f, 1f, 0.10f);
        static readonly Color HudGreen = new Color(0.36f, 0.82f, 0.44f);
        static Sprite rounded, knob;

        static RectTransform BuildSimsCanvas(TowerFloors floors)
        {
            rounded = AssetDatabase.GetBuiltinExtraResource<Sprite>("UI/Skin/UISprite.psd");
            knob = AssetDatabase.GetBuiltinExtraResource<Sprite>("UI/Skin/Knob.psd");

            var go = new GameObject("HQCanvas", typeof(RectTransform), typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
            go.layer = LayerMask.NameToLayer("UI");
            go.GetComponent<Canvas>().renderMode = RenderMode.ScreenSpaceOverlay;
            var scaler = go.GetComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1080f, 1920f); // SimsHud adapts this per orientation
            scaler.matchWidthOrHeight = 0f;
            var root = (RectTransform)go.transform;

            // Household strip (above the Sim panel).
            var household = Corner("Household", root, new Vector2(0, 0), new Vector2(24, 24 + 600 + 10), new Vector2(640, 140), Color.clear);
            household.GetComponent<Image>().raycastTarget = false;
            var cap = Label("Caption", household, "Agency", 26f, Quiet, FontStyles.Bold, 0f, 0.74f, 1f, 1f);
            cap.raycastTarget = false;
            var pt = Corner("PortraitTemplate", household, new Vector2(0, 0), Vector2.zero, new Vector2(96, 96), Color.gray, knob);
            pt.gameObject.AddComponent<Button>().targetGraphic = pt.GetComponent<Image>();
            Center(Label("Initial", pt, "A", 44f, new Color(0.05f, 0.06f, 0.08f), FontStyles.Bold, 0, 0, 1, 1));

            // Sim panel (bottom-left).
            var sim = Corner("SimPanel", root, new Vector2(0, 0), new Vector2(24, 24), new Vector2(640, 600), HudBg, rounded);
            var portrait = Panel("Portrait", sim, 0.03f, 0.75f, 0.21f, 0.97f, Color.gray); Sprite(portrait, knob);
            Center(Label("Initial", portrait, "A", 64f, new Color(0.05f, 0.06f, 0.08f), FontStyles.Bold, 0, 0, 1, 1));
            Label("Name", sim, "Sim", 44f, Ink, FontStyles.Bold, 0.24f, 0.87f, 0.86f, 0.97f);
            Label("Subtitle", sim, "", 26f, Quiet, FontStyles.Normal, 0.24f, 0.80f, 0.97f, 0.87f);
            Pill("CloseButton", sim, "×", 0.88f, 0.88f, 0.97f, 0.97f, HudLine, Ink);
            var mood = Panel("Mood", sim, 0.24f, 0.70f, 0.97f, 0.79f, Color.clear);
            var dot = Panel("Dot", mood, 0f, 0.15f, 0.055f, 0.85f, HudGreen); Sprite(dot, knob);
            Label("Label", mood, "Fine", 32f, Ink, FontStyles.Bold, 0.07f, 0f, 0.42f, 1f);
            var reason = Label("Reason", mood, "", 22f, Quiet, FontStyles.Italic, 0.42f, 0f, 1f, 1f);
            reason.textWrappingMode = TextWrappingModes.Normal;
            var tabs = Panel("Tabs", sim, 0.03f, 0.58f, 0.97f, 0.67f, Color.clear);
            string[] ids = { "needs", "traits", "career", "relations" }, words = { "Needs", "Traits", "Career", "Friends" };
            for (int i = 0; i < 4; i++) Pill("Tab_" + ids[i], tabs, words[i], i * 0.25f + 0.005f, 0f, (i + 1) * 0.25f - 0.005f, 1f, HudLine, Ink, 28f);
            var content = Panel("Content", sim, 0.03f, 0.03f, 0.97f, 0.56f, Color.clear);
            content.gameObject.AddComponent<RectMask2D>();
            var row = new GameObject("RowTemplate", typeof(RectTransform)).GetComponent<RectTransform>();
            row.gameObject.layer = LayerMask.NameToLayer("UI");
            row.SetParent(content, false);
            row.anchorMin = new Vector2(0, 1); row.anchorMax = new Vector2(1, 1); row.pivot = new Vector2(0.5f, 1);
            row.sizeDelta = new Vector2(0, 52);
            Center(Label("Icon", row, "•", 28f, HudGreen, FontStyles.Bold, 0f, 0.1f, 0.06f, 0.9f));
            Label("Label", row, "Need", 28f, Ink, FontStyles.Bold, 0.07f, 0.45f, 0.58f, 1f);
            Label("Detail", row, "", 21f, Quiet, FontStyles.Normal, 0.07f, 0f, 1f, 0.48f);
            var barBg = Panel("BarBg", row, 0.60f, 0.55f, 0.99f, 0.92f, HudLine); Sprite(barBg, rounded);
            var fill = Panel("BarFill", barBg, 0f, 0f, 0.6f, 1f, HudGreen); Sprite(fill, rounded);

            // Object panel (same place as the Sim panel; office objects).
            var obj = Corner("ObjectPanel", root, new Vector2(0, 0), new Vector2(24, 24), new Vector2(640, 600), HudBg, rounded);
            Label("Title", obj, "Object", 42f, Ink, FontStyles.Bold, 0.05f, 0.86f, 0.80f, 0.97f);
            var body = Label("Body", obj, "", 28f, Quiet, FontStyles.Normal, 0.05f, 0.04f, 0.95f, 0.84f);
            body.alignment = TextAlignmentOptions.TopLeft;
            body.textWrappingMode = TextWrappingModes.Normal;
            body.overflowMode = TextOverflowModes.Truncate;
            Pill("CloseButton", obj, "×", 0.86f, 0.87f, 0.96f, 0.97f, HudLine, Ink);

            // Floor card (city mode: a floor is selected).
            var card = Corner("FloorCard", root, new Vector2(0, 0), new Vector2(24, 24), new Vector2(880, 250), HudBg, rounded);
            Label("Title", card, "Project", 50f, Ink, FontStyles.Bold, 0.04f, 0.58f, 0.96f, 0.92f);
            var cm = Label("Meta", card, "Floor", 26f, Quiet, FontStyles.Normal, 0.04f, 0.32f, 0.96f, 0.58f);
            cm.textWrappingMode = TextWrappingModes.Normal;
            Pill("EnterButton", card, "Enter floor", 0.62f, 0.07f, 0.96f, 0.30f, Accent, new Color(0.04f, 0.05f, 0.07f));

            // Lot chip (top-left): where you are, and the way back.
            var lot = Corner("FloorHud", root, new Vector2(0, 1), new Vector2(24, -24), new Vector2(520, 150), HudBg, rounded);
            Pill("BackButton", lot, "← City", 0.03f, 0.14f, 0.29f, 0.86f, HudLine, Ink, 30f);
            Label("Title", lot, "Project", 36f, Ink, FontStyles.Bold, 0.32f, 0.50f, 0.97f, 0.92f);
            var lm = Label("Meta", lot, "Floor", 20f, Quiet, FontStyles.Normal, 0.32f, 0.06f, 0.97f, 0.50f);
            lm.textWrappingMode = TextWrappingModes.Normal;

            // Funds bar (top-right): funds, speed = autonomy, clock, menu.
            var funds = Corner("FundsBar", root, new Vector2(1, 1), new Vector2(-24, -24), new Vector2(500, 190), HudBg, rounded);
            Label("Funds", funds, "§ —", 42f, HudGreen, FontStyles.Bold, 0.05f, 0.62f, 0.78f, 0.95f);
            Pill("MenuButton", funds, "≡", 0.81f, 0.62f, 0.96f, 0.95f, HudLine, Ink, 44f);
            Label("FundsNote", funds, "Billing not linked", 22f, Quiet, FontStyles.Normal, 0.05f, 0.43f, 0.95f, 0.62f);
            Pill("Speed_pause", funds, "||", 0.05f, 0.07f, 0.24f, 0.40f, HudLine, Ink, 30f);
            Pill("Speed_play", funds, "►", 0.26f, 0.07f, 0.45f, 0.40f, HudLine, Ink, 30f);
            Pill("Speed_fast", funds, "►►", 0.47f, 0.07f, 0.66f, 0.40f, HudLine, Ink, 30f);
            Center(Label("Clock", funds, "", 24f, Ink, FontStyles.Bold, 0.68f, 0.07f, 0.97f, 0.40f));

            // Notification wall (under the funds bar).
            var notes = Corner("Notifications", root, new Vector2(1, 1), new Vector2(-24, -226), new Vector2(500, 10), Color.clear);
            notes.GetComponent<Image>().raycastTarget = false;
            var note = Corner("NoteTemplate", notes, new Vector2(1, 1), Vector2.zero, new Vector2(500, 130), HudBg, rounded);
            note.gameObject.AddComponent<Button>().targetGraphic = note.GetComponent<Image>();
            Panel("Accent", note, 0f, 0f, 0.022f, 1f, HudGreen);
            Label("Title", note, "Title", 28f, Ink, FontStyles.Bold, 0.05f, 0.62f, 0.97f, 0.94f);
            var nb = Label("Body", note, "", 21f, Quiet, FontStyles.Normal, 0.05f, 0.05f, 0.97f, 0.64f);
            nb.alignment = TextAlignmentOptions.TopLeft;
            nb.textWrappingMode = TextWrappingModes.Normal;
            nb.overflowMode = TextOverflowModes.Ellipsis;

            // Mode bar (bottom-right): Live, Build, Buy, Map.
            var modes = Corner("ModeBar", root, new Vector2(1, 0), new Vector2(-24, 24), new Vector2(120, 420), Color.clear);
            modes.GetComponent<Image>().raycastTarget = false;
            string[] mids = { "live", "build", "buy", "map" }, mwords = { "Live", "Build", "Buy", "Map" };
            for (int i = 0; i < 4; i++)
            {
                float y1 = 1f - i * 0.25f, y0 = y1 - 0.235f;
                Pill("Mode_" + mids[i], modes, mwords[i], 0f, y0, 1f, y1, HudBg, Ink, 30f);
            }

            // Buy mode catalog.
            var buy = Centered("BuyPanel", root, new Vector2(880, 880));
            Label("Title", buy, "Buy · Skills & objects", 40f, Ink, FontStyles.Bold, 0.05f, 0.91f, 0.80f, 0.98f);
            Pill("CloseButton", buy, "×", 0.86f, 0.91f, 0.96f, 0.98f, HudLine, Ink);
            var grid = Panel("Grid", buy, 0.04f, 0.23f, 0.96f, 0.89f, Color.clear);
            grid.gameObject.AddComponent<RectMask2D>();
            var items = new GameObject("Items", typeof(RectTransform)).GetComponent<RectTransform>();
            items.gameObject.layer = LayerMask.NameToLayer("UI");
            items.SetParent(grid, false);
            items.anchorMin = new Vector2(0, 1); items.anchorMax = new Vector2(1, 1); items.pivot = new Vector2(0.5f, 1);
            items.sizeDelta = new Vector2(0, 600);
            var sr = grid.gameObject.AddComponent<ScrollRect>();
            sr.content = items; sr.horizontal = false; sr.viewport = grid; sr.movementType = ScrollRect.MovementType.Clamped;
            var item = Corner("ItemTemplate", items, new Vector2(0, 1), Vector2.zero, new Vector2(186, 150), HudLine, rounded);
            item.gameObject.AddComponent<Button>().targetGraphic = item.GetComponent<Image>();
            var icon = Panel("IconBg", item, 0.30f, 0.48f, 0.70f, 0.94f, new Color(0.27f, 0.78f, 0.98f)); Sprite(icon, knob);
            Center(Label("Icon", item, "S", 40f, new Color(0.05f, 0.06f, 0.08f), FontStyles.Bold, 0.30f, 0.48f, 0.70f, 0.94f));
            var itemLabel = Center(Label("Label", item, "Item", 22f, Ink, FontStyles.Bold, 0.04f, 0.17f, 0.96f, 0.48f));
            itemLabel.textWrappingMode = TextWrappingModes.Normal;
            itemLabel.fontSizeMin = 16f;
            Center(Label("Kind", item, "Skill", 18f, Quiet, FontStyles.Normal, 0.04f, 0.02f, 0.96f, 0.20f));
            var detail = Label("Detail", buy, "", 26f, Quiet, FontStyles.Normal, 0.05f, 0.03f, 0.95f, 0.21f);
            detail.alignment = TextAlignmentOptions.TopLeft;
            detail.textWrappingMode = TextWrappingModes.Normal;

            // Map: districts.
            var map = Centered("MapPanel", root, new Vector2(760, 760));
            Label("Title", map, "Map", 44f, Ink, FontStyles.Bold, 0.06f, 0.86f, 0.80f, 0.97f);
            Pill("CloseButton", map, "×", 0.85f, 0.87f, 0.95f, 0.97f, HudLine, Ink);
            Pill("Hire_Agent", map, "+ Hire an agent", 0.06f, 0.70f, 0.94f, 0.83f, new Color(0.27f, 0.78f, 0.98f), new Color(0.05f, 0.06f, 0.08f), 30f);
            Pill("Dist_Rooms", map, "Your rooms · single agents", 0.06f, 0.54f, 0.94f, 0.67f, HudLine, Ink, 30f);
            Pill("Dist_HQ", map, "Projects Tower · your Agencies", 0.06f, 0.38f, 0.94f, 0.51f, HudLine, Ink, 30f);
            Pill("Dist_Commerce", map, "Commerce district · your chats", 0.06f, 0.22f, 0.94f, 0.35f, HudLine, Ink, 30f);
            Pill("Dist_Construction", map, "Construction site · Claude Code", 0.06f, 0.06f, 0.94f, 0.19f, HudLine, Ink, 30f);

            // Pie menu: a full-screen catcher (tap outside closes) with options around a centre.
            var pie = Panel("PieMenu", root, 0f, 0f, 1f, 1f, new Color(0f, 0f, 0f, 0.18f));
            pie.gameObject.AddComponent<Button>().targetGraphic = pie.GetComponent<Image>();
            var centre = new GameObject("Center", typeof(RectTransform)).GetComponent<RectTransform>();
            centre.gameObject.layer = LayerMask.NameToLayer("UI");
            centre.SetParent(pie, false);
            centre.anchorMin = centre.anchorMax = new Vector2(0.5f, 0.5f);
            centre.sizeDelta = Vector2.zero;
            var head = Corner("HeadBg", centre, new Vector2(0.5f, 0.5f), Vector2.zero, new Vector2(300, 64), HudBg, rounded);
            head.pivot = new Vector2(0.5f, 0.5f);
            var headText = Label("Head", centre, "Sim", 30f, HudGreen, FontStyles.Bold, 0.5f, 0.5f, 0.5f, 0.5f);
            ((RectTransform)headText.transform).sizeDelta = new Vector2(290, 60);
            Center(headText);
            var opt = Corner("OptionTemplate", centre, new Vector2(0.5f, 0.5f), Vector2.zero, new Vector2(300, 80), new Color(0.11f, 0.13f, 0.17f, 0.96f), rounded);
            opt.pivot = new Vector2(0.5f, 0.5f);
            opt.gameObject.AddComponent<Button>().targetGraphic = opt.GetComponent<Image>();
            Center(Label("Label", opt, "Action", 26f, Ink, FontStyles.Bold, 0.04f, 0f, 0.96f, 1f));

            // Main menu.
            var menu = Centered("MenuPanel", root, new Vector2(700, 940));
            Label("Title", menu, "Simgentic", 48f, Ink, FontStyles.Bold, 0.07f, 0.88f, 0.93f, 0.97f);
            Pill("Btn_Resume", menu, "Resume", 0.07f, 0.74f, 0.93f, 0.85f, Accent, new Color(0.04f, 0.05f, 0.07f));
            Pill("Btn_Refresh", menu, "Refresh city data", 0.07f, 0.61f, 0.93f, 0.72f, HudLine, Ink);
            Pill("Btn_Help", menu, "How to play", 0.07f, 0.48f, 0.93f, 0.59f, HudLine, Ink);
            Pill("Btn_Classic", menu, "Agent room", 0.07f, 0.35f, 0.93f, 0.46f, HudLine, Ink);
            Pill("Btn_Life", menu, "Agent life & budget", 0.07f, 0.22f, 0.93f, 0.33f, HudLine, Ink);
            var help = Label("Body", menu, HelpText, 22f, Quiet, FontStyles.Normal, 0.07f, 0.02f, 0.93f, 0.20f);
            help.alignment = TextAlignmentOptions.TopLeft;
            help.textWrappingMode = TextWrappingModes.Normal;
            help.overflowMode = TextOverflowModes.Truncate;

            var fade = Panel("Fade", root, 0f, 0f, 1f, 1f, new Color(0f, 0f, 0f, 0f));
            fade.GetComponent<Image>().raycastTarget = false;

            var hud = go.AddComponent<SimsHud>();
            var so = new SerializedObject(hud);
            so.FindProperty("root").objectReferenceValue = root;
            so.FindProperty("tower").objectReferenceValue = floors;
            so.ApplyModifiedPropertiesWithoutUndo();
            return root;
        }

        // ---- Play-mode debug ------------------------------------------------------------------------------

        [MenuItem("Tools/Simgentic/HQ/Debug: Go to Commerce", priority = 303)]
        static void DebugCommerce() { var n = Nav(); if (n != null) n.GoToCommerce(); }

        [MenuItem("Tools/Simgentic/HQ/Debug: Go to Construction", priority = 303)]
        static void DebugConstruction() { var n = Nav(); if (n != null) n.GoToConstruction(); }

        // Steps the first agent that can take work orders through the pipeline's stage events, one
        // stage per click, as the host would send them (StageRunner). For checking stations.
        static int debugStage;
        static readonly (string stage, string status, string note, bool pass)[] DebugStages =
        {
            ("brief", "running", "Reading the brief…", true),
            ("restate", "waiting", "Restated the goal: test", true),
            ("premise", "running", "Checking the premise…", true),
            ("build", "running", "Working…", true),
            ("verify", "running", "Failed review: 4/6 checks.", false),
            ("build", "running", "Reworking (attempt 2)…", true),
            ("verify", "running", "Passed review: 6/6 checks.", true),
            ("approve", "waiting", "Waiting for your approval: email to Rosa", true),
            ("done", "done", "Done. Cost $0.04.", true),
        };

        [MenuItem("Tools/Simgentic/HQ/Debug: Next Work-Order Stage", priority = 305)]
        static void DebugNextStage()
        {
            string id = null;
            foreach (var s in SimAgent.All)
            {
                id = StageRunner.AgentIdOf(s.Profile);
                if (id != null) break;
            }
            if (id == null) { var sb = new System.Text.StringBuilder(); foreach (var s in SimAgent.All) sb.Append(s.name).Append("=").Append(s.Profile == null ? "null" : s.Profile.id).Append("; "); Debug.Log("[Simgentic] No agent here takes work orders. " + sb.ToString().Substring(0, System.Math.Min(600, sb.Length))); return; }
            var st = DebugStages[debugStage % DebugStages.Length];
            debugStage++;
            var msg = new StageRunner.StageMsg { agentId = id, stage = st.stage, status = st.status, note = st.note, waitingFor = st.status == "waiting" ? st.stage : "", pass = st.pass };
            StageRunner.Apply(JsonUtility.ToJson(msg));
            Debug.Log($"[Simgentic] Stage {st.stage}/{st.status} → {id}");
        }

        [MenuItem("Tools/Simgentic/HQ/Debug: Select a Sim + Pie", priority = 304)]
        static void DebugSelectSim()
        {
            var n = Nav(); if (n == null) return;
            var sims = new List<SimAgent>();
            var district = Object.FindAnyObjectByType<CommerceDistrict>();
            if (n.Current == CityNavigator.Mode.Commerce && district != null) sims.AddRange(district.Sims);
            var site = Object.FindAnyObjectByType<ConstructionDistrict>();
            if (n.Current == CityNavigator.Mode.Construction && site != null) sims.AddRange(site.Sims);
            var room = Object.FindAnyObjectByType<FloorInterior>();
            if (n.Current == CityNavigator.Mode.Floor && room != null) sims.AddRange(room.Agents);
            SimAgent pick = null; float best = float.MaxValue;
            var cam = Camera.main;
            foreach (var s in sims)
            {
                if (!s.isActiveAndEnabled || s.Profile == null) continue;
                var vp = cam.WorldToViewportPoint(s.transform.position);
                if (vp.z <= 0f || vp.x < 0.1f || vp.x > 0.9f || vp.y < 0.1f || vp.y > 0.9f) continue;
                float d = (new Vector2(vp.x, vp.y) - new Vector2(0.5f, 0.5f)).sqrMagnitude;
                if (d < best) { best = d; pick = s; }
            }
            if (pick == null) { Debug.LogWarning("[Simgentic] No Sim on screen."); return; }
            SimSelection.Select(pick);
            SimsHud.Instance?.OpenPie(cam.WorldToScreenPoint(pick.transform.position + Vector3.up * pick.HeadTop * 0.6f), pick);
            Debug.Log($"[Simgentic] Selected {pick.Profile.name} ({pick.kind}), mood {pick.Profile.mood}");
        }

        [MenuItem("Tools/Simgentic/HQ/Debug: Follow a Walking Sim", priority = 308)]
        static void DebugFollowWalker()
        {
            var n = Nav(); var d = Object.FindAnyObjectByType<CommerceDistrict>();
            if (n == null || d == null) return;
            foreach (var s in d.Sims)
                if (s.Walking) { SimSelection.Select(s); n.FocusOn(s); Debug.Log($"[Simgentic] Following {s.Profile?.name}"); return; }
            Debug.LogWarning("[Simgentic] Nobody is walking right now.");
        }

        [MenuItem("Tools/Simgentic/HQ/Debug: Close Pie", priority = 305)]
        static void DebugClosePie() { SimsHud.Instance?.ClosePie(); }

        [MenuItem("Tools/Simgentic/HQ/Debug: Open Buy Mode", priority = 306)]
        static void DebugBuy() { SimsHud.Instance?.SetMode("buy"); }

        [MenuItem("Tools/Simgentic/HQ/Debug: Live Mode", priority = 307)]
        static void DebugLive() { SimsHud.Instance?.SetMode("live"); }

        // Game view with the overlay UI (pipeline screenshots render the camera only).
        [MenuItem("Tools/Simgentic/HQ/Debug: Capture Game View", priority = 320)]
        static void DebugCapture()
        {
            Directory.CreateDirectory(PreviewDir);
            string file = Path.Combine(PreviewDir, "game_capture.png");
            ScreenCapture.CaptureScreenshot(file, 3);
            Debug.Log("[Simgentic] Game view capture queued: " + file);
        }

        const string HelpText =
            "Tap a floor of the tower to visit that project's Agency. Tap an agent or a coworker to select them: " +
            "the plumbob shows their mood and the panel shows needs, skills, career and friends. " +
            "Tap a desk object to see what it holds. Speed buttons set autonomy: pause stops agents, " +
            "play lets them act when asked, fast gives them free will within their trust level. " +
            "Funds track API spend against your budget once billing is linked.";

        // Fixed-size element anchored to a corner (pivot at that corner).
        static RectTransform Corner(string name, Transform parent, Vector2 anchor, Vector2 pos, Vector2 size, Color bg, Sprite sprite = null)
        {
            var rt = Panel(name, parent, anchor.x, anchor.y, anchor.x, anchor.y, bg);
            rt.pivot = anchor;
            rt.sizeDelta = size;
            rt.anchoredPosition = pos;
            if (sprite != null) Sprite(rt, sprite);
            return rt;
        }

        static RectTransform Centered(string name, Transform parent, Vector2 size)
        {
            var rt = Corner(name, parent, new Vector2(0.5f, 0.5f), Vector2.zero, size, HudBg, rounded);
            return rt;
        }

        static void Sprite(RectTransform rt, Sprite s)
        {
            var img = rt.GetComponent<Image>();
            img.sprite = s;
            img.type = s == rounded ? Image.Type.Sliced : Image.Type.Simple;
            if (s == rounded) img.pixelsPerUnitMultiplier = 0.35f; // softer, rounder corners at HUD scale
        }

        static void Pill(string name, Transform parent, string words, float x0, float y0, float x1, float y1, Color bg, Color ink, float size = 34f)
        {
            var rt = Panel(name, parent, x0, y0, x1, y1, bg);
            Sprite(rt, rounded);
            rt.gameObject.AddComponent<Button>().targetGraphic = rt.GetComponent<Image>();
            var l = Label("Label", rt, words, size, ink, FontStyles.Bold, 0.03f, 0f, 0.97f, 1f);
            l.alignment = TextAlignmentOptions.Center;
        }

        static TextMeshProUGUI Center(TextMeshProUGUI t) { t.alignment = TextAlignmentOptions.Center; return t; }
    }
}
#endif
