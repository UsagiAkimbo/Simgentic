// SimgenticRoomsBuilder.cs — the Rooms district scene. Editor-only; part of SimgenticHQBuilder.
//
// Menu: Tools ▸ Simgentic ▸ Rooms ▸ Build Rooms Scene
//   Makes Assets/Scenes/Simgentic_Rooms.unity from the Room Building Starter Kit's Demo scene
//   (offices, blueprint tools, kit UI) and adds Simgentic: BridgeReceiver (host messages), the
//   plumbob, the Sims HUD canvas (on top of the kit's UI) and the AgentRoomsDirector that moves
//   single-function agents into finished rooms. Adds the scene to Build Settings.
//   Runs the kit fixes first (layers 8–18, Input System event systems).
#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Simgentic.EditorTools
{
    public static partial class SimgenticHQBuilder
    {
        const string RoomsScenePath = "Assets/Scenes/Simgentic_Rooms.unity";
        const string KitDemoScene = "Assets/RoomBuildingStarterKit/Demo/Demo.unity";

        [MenuItem("Tools/Simgentic/Rooms/Build Rooms Scene", priority = 410)]
        public static void BuildRoomsScene()
        {
            if (Application.isPlaying) { Debug.LogError("[Simgentic] Leave Play mode first."); return; }
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
                if (UnityEngine.SceneManagement.SceneManager.GetSceneAt(i).isDirty)
                { Debug.LogError("[Simgentic] Open scene has unsaved changes; save it first. Rooms scene not built."); return; }

            SimgenticRoomsSetup.SetUpLayers();
            SimgenticRoomsSetup.FixEventSystems();
            var ctrl = EnsureSimAssets();

            if (File.Exists(RoomsScenePath)) AssetDatabase.DeleteAsset(RoomsScenePath);
            if (!AssetDatabase.CopyAsset(KitDemoScene, RoomsScenePath)) { Debug.LogError("[Simgentic] Couldn't copy " + KitDemoScene); return; }
            var scene = EditorSceneManager.OpenScene(RoomsScenePath, OpenSceneMode.Single);

            // Sims HUD above the kit's UI.
            var canvas = BuildSimsCanvas(null);
            canvas.GetComponent<Canvas>().sortingOrder = 10;

            var plumbob = new GameObject("SimSelection").AddComponent<SimSelection>();
            var pso = new SerializedObject(plumbob);
            pso.FindProperty("material").objectReferenceValue =
                EnsureMaterial("Plumbob.mat", "Universal Render Pipeline/Unlit", new Color(0.23f, 0.82f, 0.44f));
            pso.FindProperty("size").floatValue = 0.3f; // rooms are near real scale
            pso.ApplyModifiedPropertiesWithoutUndo();

            var director = new GameObject("AgentRoomsDirector").AddComponent<AgentRoomsDirector>();
            var dso = new SerializedObject(director);
            dso.FindProperty("simPrefab").objectReferenceValue = AssetDatabase.LoadAssetAtPath<GameObject>(StickmanPrefab);
            dso.FindProperty("simController").objectReferenceValue = ctrl;
            dso.FindProperty("simScale").floatValue = 1.35f; // a touch larger than life, Sims-style, so agents read from above
            dso.FindProperty("phonePrefab").objectReferenceValue = AssetDatabase.LoadAssetAtPath<GameObject>(Kit + "SO_Deskphone_01.prefab");
            dso.FindProperty("phoneScale").floatValue = 1.0f;
            dso.ApplyModifiedPropertiesWithoutUndo();

            var bridgeAsset = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/Prefabs/BridgeReceiver.prefab");
            if (bridgeAsset != null) PrefabUtility.InstantiatePrefab(bridgeAsset, scene);
            else Debug.LogWarning("[Simgentic] BridgeReceiver prefab missing; the host can't reach the Rooms scene.");

            EditorSceneManager.SaveScene(scene, RoomsScenePath);
            EnsureInBuild(RoomsScenePath);
            Debug.Log("[Simgentic] Built " + RoomsScenePath);
        }
    }
}
#endif
