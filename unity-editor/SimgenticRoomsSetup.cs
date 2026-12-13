// SimgenticRoomsSetup.cs — wires the Room Building Starter Kit into Simgentic. Editor-only.
//
// Menu: Tools ▸ Simgentic ▸ Rooms
//   Set Up Kit Layers   The kit's prefabs store layer numbers, so its 11 layers must sit in the
//                       slots it was built with (8–18: Floor, Wall, Tile, Furniture, Door, Scene,
//                       Outline, Selectable, OfficeDoor, UnLockableObject, MeshCombine). Fills
//                       empty slots only; refuses if a slot already holds another name.
//   Fix Kit Event Systems  The kit's scenes and prefabs use StandaloneInputModule (legacy input,
//                       throws with Input System only). Swaps in InputSystemUIInputModule.
#if UNITY_EDITOR
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem.UI;

namespace Simgentic.EditorTools
{
    public static class SimgenticRoomsSetup
    {
        static readonly string[] KitLayers =
            { "Floor", "Wall", "Tile", "Furniture", "Door", "Scene", "Outline", "Selectable", "OfficeDoor", "UnLockableObject", "MeshCombine" };
        const int FirstKitLayer = 8;

        [MenuItem("Tools/Simgentic/Rooms/Set Up Kit Layers", priority = 400)]
        public static void SetUpLayers()
        {
            var tagManager = new SerializedObject(AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/TagManager.asset")[0]);
            var layers = tagManager.FindProperty("layers");
            for (int i = 0; i < KitLayers.Length; i++)
            {
                string have = layers.GetArrayElementAtIndex(FirstKitLayer + i).stringValue;
                if (!string.IsNullOrEmpty(have) && have != KitLayers[i])
                {
                    Debug.LogError($"[Simgentic] Layer {FirstKitLayer + i} is '{have}', the kit needs '{KitLayers[i]}' there. Nothing changed.");
                    return;
                }
            }
            int added = 0;
            for (int i = 0; i < KitLayers.Length; i++)
            {
                var slot = layers.GetArrayElementAtIndex(FirstKitLayer + i);
                if (slot.stringValue == KitLayers[i]) continue;
                slot.stringValue = KitLayers[i];
                added++;
            }
            tagManager.ApplyModifiedPropertiesWithoutUndo();
            AssetDatabase.SaveAssets();
            Debug.Log($"[Simgentic] Room kit layers ready (8–18), {added} added.");
        }

        const string KitRoot = "Assets/RoomBuildingStarterKit";

        [MenuItem("Tools/Simgentic/Rooms/Fix Kit Event Systems", priority = 401)]
        public static void FixEventSystems()
        {
            if (Application.isPlaying) { Debug.LogError("[Simgentic] Leave Play mode first."); return; }
            if (!EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo()) return;
            var current = EditorSceneManager.GetActiveScene().path;
            int fixedCount = 0;

            foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { KitRoot }))
            {
                string path = AssetDatabase.GUIDToAssetPath(guid);
                var root = PrefabUtility.LoadPrefabContents(path);
                int n = Swap(root.GetComponentsInChildren<StandaloneInputModule>(true));
                if (n > 0) { PrefabUtility.SaveAsPrefabAsset(root, path); fixedCount += n; Debug.Log("[Simgentic] Input module fixed in " + path); }
                PrefabUtility.UnloadPrefabContents(root);
            }
            foreach (var guid in AssetDatabase.FindAssets("t:Scene", new[] { KitRoot }))
            {
                string path = AssetDatabase.GUIDToAssetPath(guid);
                var scene = EditorSceneManager.OpenScene(path, OpenSceneMode.Single);
                int n = 0;
                foreach (var go in scene.GetRootGameObjects()) n += Swap(go.GetComponentsInChildren<StandaloneInputModule>(true));
                if (n > 0) { EditorSceneManager.SaveScene(scene); fixedCount += n; Debug.Log("[Simgentic] Input module fixed in " + path); }
            }
            if (!string.IsNullOrEmpty(current)) EditorSceneManager.OpenScene(current, OpenSceneMode.Single);
            Debug.Log($"[Simgentic] Kit event systems: {fixedCount} input module(s) swapped to InputSystemUIInputModule.");
        }

        static int Swap(StandaloneInputModule[] modules)
        {
            int n = 0;
            foreach (var m in modules)
            {
                if (m == null) continue;
                // Prefab instances inside scenes are fixed through their prefab asset.
                if (PrefabUtility.IsPartOfPrefabInstance(m) && !PrefabUtility.IsAddedComponentOverride(m)) continue;
                var go = m.gameObject;
                Object.DestroyImmediate(m, true);
                if (!go.TryGetComponent<InputSystemUIInputModule>(out _)) go.AddComponent<InputSystemUIInputModule>();
                n++;
            }
            return n;
        }
    }
}
#endif
