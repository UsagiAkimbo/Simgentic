#if UNITY_EDITOR
using System.Collections.Generic;
using TMPro;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Simgentic.EditorTools
{
    // Builds the town around the office in the Rooms scene: the Coffee Shop, Library, Apartment and
    // Gym (MobileCity buildings, as shells agents walk into) and the Park (fountain, benches, trees),
    // each with its sign and the path agents walk from the office. Replaces the kit's two grey
    // "buy this office" placeholder blocks, which stood where the town goes. Run it again to rebuild.
    // Numbers are world metres for the Tech Park lot (see Snapshot Grounds).
    public static class SimgenticTownBuilder
    {
        const string RoomsScenePath = "Assets/Scenes/Simgentic_Rooms.unity";
        const string City = "Assets/MobileCity/Prefab/";

        class Spec
        {
            public string id, title, doing, exit, prefab;
            public Rect area;            // x, z, width, depth
            public Vector3 face;         // which way the front (door) faces
            public Vector3 door;
            public Vector3[] path;
            public Vector2 stay;
            public float yaw;            // extra turn if the model's front isn't its -Z
            public float maxHeight = 12f; // keep it low: the camera looks across the lot
            public float maxScale = 2.5f;
        }

        static readonly Spec[] Venues =
        {
            new Spec { id = "coffee", title = "Coffee Shop", doing = "having coffee", exit = "north", prefab = City + "buildings/shop/shop 7.prefab",
                area = new Rect(-30f, 24f, 13f, 12f), maxHeight = 10f, face = Vector3.right, door = new Vector3(-15.5f, 0f, 30f),
                path = new[] { new Vector3(11f, 0f, 48f), new Vector3(-10f, 0f, 48f), new Vector3(-10f, 0f, 30f) }, stay = new Vector2(60f, 140f) },
            new Spec { id = "library", title = "Library", doing = "studying", exit = "south", prefab = City + "buildings/retro/old building 2.prefab",
                area = new Rect(-32f, -13f, 17f, 15f), maxHeight = 10f, face = Vector3.right, door = new Vector3(-15.5f, 0f, -5.5f),
                path = new[] { new Vector3(18.5f, 0f, -15f), new Vector3(-10f, 0f, -15f), new Vector3(-10f, 0f, -5.5f) }, stay = new Vector2(90f, 180f) },
            new Spec { id = "apartment", title = "Apartment", doing = "at home", exit = "south", prefab = City + "buildings/resident_office/building a 3.prefab",
                area = new Rect(-20f, -42f, 20f, 17f), maxHeight = 18f, face = Vector3.forward, door = new Vector3(-10f, 0f, -23f),
                path = new[] { new Vector3(18.5f, 0f, -15f), new Vector3(-10f, 0f, -15f) }, stay = new Vector2(60f, 120f) },
            new Spec { id = "gym", title = "Gym", doing = "working out", exit = "south", prefab = City + "buildings/suburb/house hangar 1.prefab",
                area = new Rect(30f, -42f, 26f, 20f), maxHeight = 11f, maxScale = 2.6f, face = Vector3.forward, door = new Vector3(43f, 0f, -20.5f),
                path = new[] { new Vector3(18.5f, 0f, -15f), new Vector3(43f, 0f, -15f) }, stay = new Vector2(80f, 160f) },
        };

        [MenuItem("Tools/Simgentic/Rooms/Build Town", priority = 412)]
        public static void Build()
        {
            if (Application.isPlaying) { Debug.LogError("[Simgentic] Leave Play mode first."); return; }
            var scene = EditorSceneManager.GetActiveScene().path == RoomsScenePath ? EditorSceneManager.GetActiveScene() : EditorSceneManager.OpenScene(RoomsScenePath, OpenSceneMode.Single);

            var old = GameObject.Find("Town");
            if (old != null) Object.DestroyImmediate(old);
            foreach (var name in new[] { "TechParkBuildingLeftUp", "TechParkBuildingRightUp" })
            {
                foreach (var t in Object.FindObjectsByType<Transform>(FindObjectsInactive.Include, FindObjectsSortMode.None))
                    if (t.name == name) t.gameObject.SetActive(false);
            }

            var town = new GameObject("Town");
            var map = town.AddComponent<TownMap>();
            float y = 0.12f;

            foreach (var v in Venues) BuildVenue(town.transform, v, y);
            BuildPark(town.transform, y);

            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene, RoomsScenePath);
            Debug.Log("[Simgentic] Built the town in " + RoomsScenePath);
        }

        static void BuildVenue(Transform parent, Spec s, float y)
        {
            var root = new GameObject("Venue_" + s.id);
            root.transform.SetParent(parent, false);
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(s.prefab);
            float top = 6f;
            var door = s.door;
            if (prefab == null) Debug.LogWarning("[Simgentic] Missing " + s.prefab);
            else
            {
                var model = (GameObject)PrefabUtility.InstantiatePrefab(prefab, root.transform);
                model.name = "Model";
                model.transform.rotation = Quaternion.LookRotation(-s.face, Vector3.up) * Quaternion.Euler(0f, s.yaw, 0f);
                var b = Bounds(model);
                float scale = Mathf.Min(s.maxScale, Mathf.Min(s.area.width / Mathf.Max(0.1f, b.size.x), s.area.height / Mathf.Max(0.1f, b.size.z)));
                scale = Mathf.Min(scale, s.maxHeight / Mathf.Max(0.1f, b.size.y));
                model.transform.localScale *= scale;
                b = Bounds(model);
                var centre = new Vector3(s.area.x + s.area.width / 2f, 0f, s.area.y + s.area.height / 2f);
                model.transform.position += new Vector3(centre.x - b.center.x, y - b.min.y, centre.z - b.center.z);
                var fb = Bounds(model);
                top = fb.max.y;
                // The door: the middle of the model's front face, a step out.
                door = s.face.x > 0.5f ? new Vector3(fb.max.x + 0.5f, 0f, fb.center.z)
                     : s.face.x < -0.5f ? new Vector3(fb.min.x - 0.5f, 0f, fb.center.z)
                     : s.face.z > 0.5f ? new Vector3(fb.center.x, 0f, fb.max.z + 0.5f)
                     : new Vector3(fb.center.x, 0f, fb.min.z - 0.5f);
                foreach (var c in model.GetComponentsInChildren<Collider>()) Object.DestroyImmediate(c); // taps and paths go through
            }
            var v = root.AddComponent<TownVenue>();
            v.id = s.id; v.title = s.title; v.doing = s.doing; v.exit = s.exit; v.indoor = true;
            v.door = new Vector3(door.x, y, door.z);
            v.path = Lift(s.path, y);
            v.staySeconds = s.stay;
            v.sign = Sign(root.transform, s.title, new Vector3(s.area.x + s.area.width / 2f, top + 1.8f, s.area.y + s.area.height / 2f));
        }

        static void BuildPark(Transform parent, float y)
        {
            var root = new GameObject("Venue_park");
            root.transform.SetParent(parent, false);
            var centre = new Vector3(-23f, y, 13f);
            Place(root.transform, City + "park/water/fountain 1.prefab", centre, 0f, 4f);
            var seats = new List<Vector3>();
            var benches = new[] { new Vector3(0f, 0f, 5f), new Vector3(0f, 0f, -5f), new Vector3(-5.5f, 0f, 0f), new Vector3(5.5f, 0f, 0f) };
            foreach (var off in benches)
            {
                var at = centre + off;
                float yaw = Quaternion.LookRotation(-off).eulerAngles.y;
                Place(root.transform, City + "park/dryland/bench 1.prefab", at, yaw, 2.2f);
                seats.Add(at - off.normalized * 1.1f + Vector3.Cross(Vector3.up, off.normalized) * 0.5f);
                seats.Add(at - off.normalized * 1.1f - Vector3.Cross(Vector3.up, off.normalized) * 0.5f);
            }
            foreach (var corner in new[] { new Vector3(-31f, y, 6f), new Vector3(-31f, y, 20f), new Vector3(-15.5f, y, 6f), new Vector3(-15.5f, y, 20f) })
                PlaceTall(root.transform, City + "park/dryland/tree 1 street.prefab", corner, Random.Range(0f, 360f), 6.5f);
            foreach (var spot in new[] { new Vector3(-28f, y, 8.5f), new Vector3(-18f, y, 17.5f), new Vector3(-28f, y, 17.5f), new Vector3(-18f, y, 8.5f) })
                Place(root.transform, City + "park/dryland/flowerbed 1.prefab", spot, 0f, 2.2f);
            foreach (var spot in new[] { new Vector3(-31f, y, 13f), new Vector3(-23f, y, 20.5f), new Vector3(-23f, y, 5.5f) })
                Place(root.transform, City + "park/dryland/bush 1.prefab", spot, Random.Range(0f, 360f), 2.2f);

            var v = root.AddComponent<TownVenue>();
            v.id = "park"; v.title = "Park"; v.doing = "taking a break"; v.exit = "north"; v.indoor = false;
            v.door = new Vector3(-14f, y, 13f);
            v.path = Lift(new[] { new Vector3(11f, 0f, 48f), new Vector3(-10f, 0f, 48f), new Vector3(-10f, 0f, 13f), new Vector3(-14f, 0f, 13f) }, y);
            v.seats = seats.ToArray();
            v.centre = centre;
            v.staySeconds = new Vector2(60f, 130f);
            v.sign = Sign(root.transform, "Park", centre + new Vector3(0f, 5.5f, 0f));
        }

        /// <summary>Place a prefab standing at a spot; fit (if fit &gt; 0) scales its widest side to that many metres.</summary>
        static void Place(Transform parent, string path, Vector3 at, float yaw, float fit)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (prefab == null) { Debug.LogWarning("[Simgentic] Missing " + path); return; }
            var go = (GameObject)PrefabUtility.InstantiatePrefab(prefab, parent);
            go.transform.rotation = Quaternion.Euler(0f, yaw, 0f);
            if (fit > 0f)
            {
                var b0 = Bounds(go);
                float w = Mathf.Max(b0.size.x, b0.size.z);
                if (w > 0.01f) go.transform.localScale *= fit / w;
            }
            var b = Bounds(go);
            go.transform.position += new Vector3(at.x - b.center.x, at.y - b.min.y, at.z - b.center.z);
            foreach (var c in go.GetComponentsInChildren<Collider>()) Object.DestroyImmediate(c);
        }

        /// <summary>Place a prefab scaled to a height in metres.</summary>
        static void PlaceTall(Transform parent, string path, Vector3 at, float yaw, float height)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (prefab == null) { Debug.LogWarning("[Simgentic] Missing " + path); return; }
            var go = (GameObject)PrefabUtility.InstantiatePrefab(prefab, parent);
            go.transform.rotation = Quaternion.Euler(0f, yaw, 0f);
            var b0 = Bounds(go);
            if (b0.size.y > 0.01f) go.transform.localScale *= height / b0.size.y;
            var b = Bounds(go);
            go.transform.position += new Vector3(at.x - b.center.x, at.y - b.min.y, at.z - b.center.z);
            foreach (var c in go.GetComponentsInChildren<Collider>()) Object.DestroyImmediate(c);
        }

        static TextMeshPro Sign(Transform parent, string text, Vector3 at)
        {
            var go = new GameObject("Sign");
            go.transform.SetParent(parent, false);
            go.transform.position = at;
            var tmp = go.AddComponent<TextMeshPro>();
            tmp.text = text;
            tmp.fontSize = 14f;
            tmp.fontStyle = FontStyles.Bold;
            tmp.alignment = TextAlignmentOptions.Center;
            tmp.color = new Color(0.98f, 0.98f, 1f);
            tmp.outlineWidth = 0.22f;
            tmp.outlineColor = new Color32(12, 16, 28, 255);
            tmp.rectTransform.sizeDelta = new Vector2(20f, 6f);
            tmp.textWrappingMode = TextWrappingModes.NoWrap;
            var cam = Camera.main;
            if (cam != null) go.transform.rotation = cam.transform.rotation;
            return tmp;
        }

        static Vector3[] Lift(Vector3[] pts, float y)
        {
            var o = new Vector3[pts.Length];
            for (int i = 0; i < pts.Length; i++) o[i] = new Vector3(pts[i].x, y, pts[i].z);
            return o;
        }

        static Bounds Bounds(GameObject go)
        {
            var rs = go.GetComponentsInChildren<Renderer>();
            if (rs.Length == 0) return new Bounds(go.transform.position, Vector3.one);
            var b = rs[0].bounds;
            foreach (var r in rs) b.Encapsulate(r.bounds);
            return b;
        }
    }
}
#endif
