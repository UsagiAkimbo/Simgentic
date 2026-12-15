#if UNITY_EDITOR
using System.IO;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Simgentic.EditorTools
{
    // A top-down picture of the Rooms scene's grounds (Logs/grounds.png) plus the world bounds of its
    // big pieces (Logs/grounds.txt), for laying out the town around the office.
    public static class SimgenticGroundsSnapshot
    {
        const string RoomsScenePath = "Assets/Scenes/Simgentic_Rooms.unity";

        [MenuItem("Tools/Simgentic/Rooms/Snapshot Grounds", priority = 420)]
        public static void Snapshot()
        {
            if (Application.isPlaying) { Debug.LogError("[Simgentic] Leave Play mode first."); return; }
            if (EditorSceneManager.GetActiveScene().path != RoomsScenePath) EditorSceneManager.OpenScene(RoomsScenePath, OpenSceneMode.Single);
            float minX = -90, maxX = 90, minZ = -110, maxZ = 110;
            var go = new GameObject("GroundsCam");
            try
            {
                var cam = go.AddComponent<Camera>();
                cam.orthographic = true;
                cam.orthographicSize = (maxZ - minZ) / 2f;
                cam.aspect = (maxX - minX) / (maxZ - minZ);
                cam.transform.position = new Vector3((minX + maxX) / 2f, 200f, (minZ + maxZ) / 2f);
                cam.transform.rotation = Quaternion.Euler(90f, 0f, 0f); // +z up in the picture, +x right
                cam.clearFlags = CameraClearFlags.SolidColor;
                cam.backgroundColor = Color.black;
                cam.nearClipPlane = 1f; cam.farClipPlane = 400f;
                int w = 1440, h = Mathf.RoundToInt(w / cam.aspect);
                var rt = new RenderTexture(w, h, 24);
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                var tex = new Texture2D(w, h, TextureFormat.RGB24, false);
                tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                tex.Apply();
                RenderTexture.active = null;
                cam.targetTexture = null;
                Directory.CreateDirectory("Logs");
                File.WriteAllBytes("Logs/grounds.png", tex.EncodeToPNG());
                Object.DestroyImmediate(rt);
                Object.DestroyImmediate(tex);
            }
            finally { Object.DestroyImmediate(go); }

            var sb = new StringBuilder();
            sb.AppendLine($"picture: x {-90}..{90} left→right, z {110}..{-110} top→bottom, 1440 px wide");
            foreach (var t in Object.FindObjectsByType<Transform>(FindObjectsInactive.Include, FindObjectsSortMode.None))
            {
                if (t.parent == null || (t.parent.name != "TechPark" && t.parent.name != "Offices" && t.parent.name != "UnlockableBuildings" && t.parent.name != "TechParkArounds" && t.name != "City" && t.parent.name != "Rooms")) continue;
                var rs = t.GetComponentsInChildren<Renderer>(true);
                if (rs.Length == 0) { sb.AppendLine($"{Path(t)} pos={t.position} (no renderers)"); continue; }
                var b = rs[0].bounds; foreach (var r in rs) b.Encapsulate(r.bounds);
                sb.AppendLine($"{Path(t)} active={t.gameObject.activeInHierarchy} x {b.min.x:F1}..{b.max.x:F1} z {b.min.z:F1}..{b.max.z:F1} y {b.min.y:F1}..{b.max.y:F1}");
            }
            File.WriteAllText("Logs/grounds.txt", sb.ToString());

            // How it looks in the game: from the scene's camera, and from higher up over the town.
            var main = Camera.main;
            if (main != null)
            {
                Render(main.transform.position, main.transform.rotation, main.fieldOfView, "Logs/gameview.png");
                Render(new Vector3(11f, 95f, 75f), Quaternion.Euler(55f, 180f, 0f), 60f, "Logs/townview.png");
            }
            Debug.Log("[Simgentic] Wrote Logs/grounds.png and Logs/grounds.txt");
        }

        static void Render(Vector3 pos, Quaternion rot, float fov, string file)
        {
            var go = new GameObject("ViewCam");
            try
            {
                var cam = go.AddComponent<Camera>();
                cam.transform.SetPositionAndRotation(pos, rot);
                cam.fieldOfView = fov;
                cam.nearClipPlane = 0.3f; cam.farClipPlane = 600f;
                cam.clearFlags = CameraClearFlags.SolidColor;
                cam.backgroundColor = new Color(0.5f, 0.7f, 0.9f);
                var rt = new RenderTexture(1280, 800, 24);
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                var tex = new Texture2D(1280, 800, TextureFormat.RGB24, false);
                tex.ReadPixels(new Rect(0, 0, 1280, 800), 0, 0);
                tex.Apply();
                RenderTexture.active = null;
                cam.targetTexture = null;
                File.WriteAllBytes(file, tex.EncodeToPNG());
                Object.DestroyImmediate(rt);
                Object.DestroyImmediate(tex);
            }
            finally { Object.DestroyImmediate(go); }
        }

        static string Path(Transform t) => t.parent == null ? t.name : Path(t.parent) + "/" + t.name;
    }
}
#endif
