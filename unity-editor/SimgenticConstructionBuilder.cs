// SimgenticConstructionBuilder.cs — the Construction district in the HQ scene. Editor-only; part
// of SimgenticHQBuilder. Called by Build HQ Preview Scene.
//
// Places the district origin west of the tower and wires ConstructionDistrict to Blockout pieces
// (meshes only) and URP materials made here: Blockout's own materials use built-in-pipeline
// surface shaders, which render magenta in URP. Everything else is spawned at runtime from the
// manifest (see ConstructionDistrict.cs).
#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace Simgentic.EditorTools
{
    public static partial class SimgenticHQBuilder
    {
        const string BlockoutPrefabs = "Assets/Blockout/Prefabs/";

        static ConstructionDistrict BuildConstruction(Scene scene, TowerFloors floors, RuntimeAnimatorController ctrl)
        {
            var root = new GameObject("ConstructionDistrict");
            var origin = new GameObject("Origin").transform;
            origin.SetParent(root.transform, false);
            origin.position = new Vector3(-118f, 0f, -24f); // first plot; more plots go west (-x), then north

            var district = root.AddComponent<ConstructionDistrict>();
            var so = new SerializedObject(district);
            so.FindProperty("tower").objectReferenceValue = floors;
            so.FindProperty("origin").objectReferenceValue = origin;
            so.FindProperty("blockPrefab").objectReferenceValue = Blockout("Blocks Basic/Block_1x1x1");
            so.FindProperty("fencePrefab").objectReferenceValue = Blockout("Dynamic/Fence_Basic_1");
            so.FindProperty("conePrefab").objectReferenceValue = Blockout("Dynamic/Cone_1");
            so.FindProperty("barricadePrefab").objectReferenceValue = Blockout("Dynamic/Barricade");
            so.FindProperty("cratePrefab").objectReferenceValue = Blockout("Dynamic/Crate_1x1x1");
            so.FindProperty("palletPrefab").objectReferenceValue = Blockout("Dynamic/Pallet_Closed");
            so.FindProperty("containerPrefab").objectReferenceValue = Blockout("Dynamic/Shipping_Container");
            so.FindProperty("skipPrefab").objectReferenceValue = Blockout("Dynamic/Skip_1");
            so.FindProperty("toolboxPrefab").objectReferenceValue = Blockout("Dynamic/Tool_Box_1");
            so.FindProperty("concrete").objectReferenceValue = EnsureMaterial("Construction_Concrete.mat", "Universal Render Pipeline/Lit", new Color(0.68f, 0.68f, 0.70f));
            so.FindProperty("hologram").objectReferenceValue = EnsureTransparent("Construction_Hologram.mat", new Color(0.35f, 0.85f, 1f, 0.3f));
            so.FindProperty("safety").objectReferenceValue = EnsureMaterial("Construction_Safety.mat", "Universal Render Pipeline/Lit", new Color(0.98f, 0.52f, 0.12f));
            so.FindProperty("steel").objectReferenceValue = EnsureMaterial("Construction_Steel.mat", "Universal Render Pipeline/Lit", new Color(0.95f, 0.74f, 0.15f));
            so.FindProperty("wood").objectReferenceValue = EnsureMaterial("Construction_Wood.mat", "Universal Render Pipeline/Lit", new Color(0.62f, 0.46f, 0.28f));
            so.FindProperty("dirt").objectReferenceValue = EnsureMaterial("Construction_Dirt.mat", "Universal Render Pipeline/Lit", new Color(0.46f, 0.37f, 0.27f));
            so.FindProperty("signPlate").objectReferenceValue = EnsureMaterial("SignPlate.mat", "Universal Render Pipeline/Unlit", new Color(0.09f, 0.10f, 0.13f));
            so.FindProperty("hardHat").objectReferenceValue = EnsureMaterial("Construction_HardHat.mat", "Universal Render Pipeline/Lit", Color.white);
            so.FindProperty("simPrefab").objectReferenceValue = AssetDatabase.LoadAssetAtPath<GameObject>(StickmanPrefab);
            so.FindProperty("simController").objectReferenceValue = ctrl;
            so.FindProperty("simScale").floatValue = 1.7f;
            so.ApplyModifiedPropertiesWithoutUndo();
            return district;
        }

        static GameObject Blockout(string path)
        {
            var go = AssetDatabase.LoadAssetAtPath<GameObject>(BlockoutPrefabs + path + ".prefab");
            if (go == null) Debug.LogWarning("[Simgentic] Missing Blockout prefab " + path);
            return go;
        }

        // A URP Unlit material set up for alpha blending (the floor being built).
        static Material EnsureTransparent(string file, Color color)
        {
            var mat = EnsureMaterial(file, "Universal Render Pipeline/Unlit", color);
            mat.SetFloat("_Surface", 1f);
            mat.SetFloat("_Blend", 0f);
            mat.SetOverrideTag("RenderType", "Transparent");
            mat.SetFloat("_SrcBlend", (float)BlendMode.SrcAlpha);
            mat.SetFloat("_DstBlend", (float)BlendMode.OneMinusSrcAlpha);
            mat.SetFloat("_SrcBlendAlpha", (float)BlendMode.One);
            mat.SetFloat("_DstBlendAlpha", (float)BlendMode.OneMinusSrcAlpha);
            mat.SetFloat("_ZWrite", 0f);
            mat.EnableKeyword("_SURFACE_TYPE_TRANSPARENT");
            mat.renderQueue = (int)RenderQueue.Transparent;
            mat.SetColor("_BaseColor", color);
            EditorUtility.SetDirty(mat);
            return mat;
        }
    }
}
#endif
