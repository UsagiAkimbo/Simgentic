#if UNITY_EDITOR
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace Simgentic.EditorTools
{
    // Logs/prefab-sizes.txt: width x depth x height (metres, unscaled) of MobileCity buildings and
    // plants, for choosing town buildings.
    public static class SimgenticPrefabSizes
    {
        [MenuItem("Tools/Simgentic/Rooms/List Prefab Sizes", priority = 421)]
        public static void List()
        {
            var sb = new StringBuilder();
            foreach (var dir in new[] { "Assets/MobileCity/Prefab/buildings", "Assets/MobileCity/Prefab/park", "Assets/MobileCity/Prefab/misc", "Assets/Blockout/Prefabs/Foliage" })
            {
                foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { dir }))
                {
                    var path = AssetDatabase.GUIDToAssetPath(guid);
                    var go = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    var inst = (GameObject)PrefabUtility.InstantiatePrefab(go);
                    try
                    {
                        var rs = inst.GetComponentsInChildren<Renderer>();
                        if (rs.Length == 0) continue;
                        var b = rs[0].bounds; foreach (var r in rs) b.Encapsulate(r.bounds);
                        sb.AppendLine($"{path.Replace("Assets/MobileCity/Prefab/", "")}\t{b.size.x:F1} x {b.size.z:F1} x {b.size.y:F1}");
                    }
                    finally { Object.DestroyImmediate(inst); }
                }
            }
            File.WriteAllText("Logs/prefab-sizes.txt", sb.ToString());
            Debug.Log("[Simgentic] Wrote Logs/prefab-sizes.txt");
        }
    }
}
#endif
