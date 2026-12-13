// DashboardPanelBuilder.cs — generates the Sprint F "Agent Monitor" hierarchy in the open scene.
//
// Editor-only. Menu: Tools ▸ Simgentic ▸ Build Dashboard Panel (and Rebuild).
//
// Builds exactly the hierarchy DashboardController expects (docs/SPRINT_F.md): every named
// child is a DIRECT child of DashboardPanel, because the controller looks them up with
// transform.Find(name). Layout uses anchors as fractions of the panel, so it adapts from a
// phone to a desktop window without a layout group on the panel itself:
//
//   ┌ Title ─────────────────────────────────────────────┐
//   │ Stats: ActiveAgents | Sessions | Response | Error   │
//   │ Agents (AgentList)       │ Health (HealthList)      │
//   │ Sprints (SprintList)     │ Sessions, 14 days (chart)│
//   └─────────────────────────────────────────────────────┘
//
// The panel is placed under OverlayCanvas BEFORE the radial menu and its panels, so they draw
// on top and the Progress icon can still close the dashboard. It starts inactive.
// The scene is saved only if it had no unsaved changes before the build (so your own unsaved
// edits are never swept into a save); otherwise it is left dirty for you to save.
#if UNITY_EDITOR
using TMPro;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.UI;

namespace Simgentic.EditorTools
{
    public static class DashboardPanelBuilder
    {
        const string CanvasName = "OverlayCanvas";
        const string PanelName = "DashboardPanel";

        static readonly Color PanelBg = new Color(0.07f, 0.08f, 0.11f, 1f); // opaque: UI alpha blends far lighter in WebGL than in the Editor
        static readonly Color TileBg = new Color(1f, 1f, 1f, 0.06f);
        static readonly Color Ink = new Color(0.95f, 0.96f, 0.98f, 1f);
        static readonly Color Quiet = new Color(0.66f, 0.69f, 0.75f, 1f);
        static readonly Color BarTrack = new Color(1f, 1f, 1f, 0.10f);
        const float Pad = 0.015f; // gap between regions, as a fraction of the panel

        [MenuItem("Tools/Simgentic/Build Dashboard Panel", priority = 20)]
        public static void Build() => BuildInternal(replace: false);

        [MenuItem("Tools/Simgentic/Rebuild Dashboard Panel", priority = 21)]
        public static void Rebuild() => BuildInternal(replace: true);

        static void BuildInternal(bool replace)
        {
            var canvasGo = GameObject.Find(CanvasName);
            if (canvasGo == null || canvasGo.GetComponent<Canvas>() == null)
            {
                Debug.LogError($"[Simgentic] No active '{CanvasName}' Canvas in the open scene. Open Sprint_B_Stage first.");
                return;
            }

            var scene = canvasGo.scene;
            bool wasDirty = scene.isDirty;

            var existing = canvasGo.transform.Find(PanelName);
            if (existing != null)
            {
                if (!replace)
                {
                    Debug.Log($"[Simgentic] '{PanelName}' already exists under {CanvasName}. Use Rebuild Dashboard Panel to replace it.");
                    return;
                }
                Undo.DestroyObjectImmediate(existing.gameObject);
            }

            var panel = NewUI(PanelName, canvasGo.transform);
            Stretch(panel, 0.04f, 0.06f, 0.96f, 0.94f);
            AddImage(panel, PanelBg, raycast: true);

            // Header
            var title = Text("Title", panel.transform, "Agent Monitor", 26, Ink, FontStyles.Bold);
            Stretch(title, 0.02f, 0.90f, 0.98f, 0.98f);

            // Stat tiles
            var stats = NewUI("Stats", panel.transform);
            Stretch(stats, 0.02f, 0.76f, 0.98f, 0.89f);
            var hl = stats.AddComponent<HorizontalLayoutGroup>();
            hl.spacing = 12; hl.childControlWidth = true; hl.childControlHeight = true;
            hl.childForceExpandWidth = true; hl.childForceExpandHeight = true;
            StatTile(stats.transform, "Stat_ActiveAgents", "Active agents");
            StatTile(stats.transform, "Stat_Sessions", "Sessions today");
            StatTile(stats.transform, "Stat_Response", "Avg response");
            StatTile(stats.transform, "Stat_Error", "Error rate");

            // Left column: agents (top) and sprints (bottom). Right: health and sessions chart.
            const float midX = 0.5f;
            SectionLabel(panel.transform, "Label_Agents", "Agents", 0.02f, 0.69f, midX - Pad, 0.74f);
            var agentList = List(panel.transform, "AgentList", 0.02f, 0.40f, midX - Pad, 0.69f);
            AgentRow(agentList.transform);

            SectionLabel(panel.transform, "Label_Health", "Health", midX + Pad, 0.69f, 0.98f, 0.74f);
            var healthList = List(panel.transform, "HealthList", midX + Pad, 0.40f, 0.98f, 0.69f);
            HealthRow(healthList.transform);

            SectionLabel(panel.transform, "Label_Sprints", "Sprints", 0.02f, 0.33f, midX - Pad, 0.38f);
            var sprintList = List(panel.transform, "SprintList", 0.02f, 0.03f, midX - Pad, 0.33f);
            SprintRow(sprintList.transform);

            SectionLabel(panel.transform, "Label_Sessions", "Sessions, last 14 days", midX + Pad, 0.33f, 0.98f, 0.38f);
            var chart = NewUI("SessionsChart", panel.transform);
            Stretch(chart, midX + Pad, 0.05f, 0.98f, 0.31f);

            // Attach the controller (exists once the bridge scripts are synced and compiled).
            var controllerType = System.Type.GetType("DashboardController, Assembly-CSharp");
            if (controllerType != null) panel.AddComponent(controllerType);
            else Debug.LogWarning("[Simgentic] DashboardController isn't compiled yet. Sync bridge scripts, let Unity " +
                                  "recompile, then run Rebuild Dashboard Panel to attach it.");

            // Draw beneath the radial menu and its panels so the Progress icon stays reachable.
            int under = SiblingIndexOf(canvasGo.transform, "PanelContainer", "RadialMenu Base");
            if (under >= 0) panel.transform.SetSiblingIndex(under);

            panel.SetActive(false);
            Undo.RegisterCreatedObjectUndo(panel, "Build Dashboard Panel");
            EditorSceneManager.MarkSceneDirty(scene);

            if (!wasDirty && EditorSceneManager.SaveScene(scene))
                Debug.Log($"[Simgentic] Built {PanelName} under {CanvasName} and saved {scene.name}.");
            else
                Debug.Log($"[Simgentic] Built {PanelName} under {CanvasName}. The scene had unsaved changes, so it was " +
                          "left unsaved: save it when you're ready.");
        }

        // ---- Pieces ------------------------------------------------------------------

        static void StatTile(Transform parent, string name, string caption)
        {
            var tile = NewUI(name, parent);
            AddImage(tile, TileBg, raycast: false);
            var cap = Text("Caption", tile.transform, caption, 13, Quiet, FontStyles.Normal);
            Stretch(cap, 0.06f, 0.58f, 0.94f, 0.94f);
            var val = Text("Value", tile.transform, "-", 24, Ink, FontStyles.Bold);
            Stretch(val, 0.06f, 0.06f, 0.94f, 0.60f);
        }

        static void SectionLabel(Transform parent, string name, string words, float x0, float y0, float x1, float y1)
        {
            var t = Text(name, parent, words, 15, Quiet, FontStyles.Bold);
            Stretch(t, x0, y0, x1, y1);
        }

        static GameObject List(Transform parent, string name, float x0, float y0, float x1, float y1)
        {
            var list = NewUI(name, parent);
            Stretch(list, x0, y0, x1, y1);
            list.AddComponent<RectMask2D>(); // long lists clip instead of spilling over other sections
            var vl = list.AddComponent<VerticalLayoutGroup>();
            vl.spacing = 6; vl.childAlignment = TextAnchor.UpperLeft;
            vl.childControlWidth = true; vl.childControlHeight = true;
            vl.childForceExpandWidth = true; vl.childForceExpandHeight = false;
            return list;
        }

        static void AgentRow(Transform list)
        {
            var row = Row("AgentRowTemplate", list, 30);
            var hl = row.AddComponent<HorizontalLayoutGroup>();
            hl.spacing = 8; hl.childAlignment = TextAnchor.MiddleLeft;
            hl.childControlWidth = true; hl.childControlHeight = true;
            hl.childForceExpandWidth = false; hl.childForceExpandHeight = false;

            var dot = NewUI("Dot", row.transform);
            AddImage(dot, Quiet, raycast: false);
            Size(dot, 12, 12, 0);

            Size(Text("Name", row.transform, "Agent", 15, Ink, FontStyles.Bold), 0, 24, 2f);
            Size(Text("Category", row.transform, "Category", 13, Quiet, FontStyles.Normal), 0, 24, 1.5f);
            Size(Text("State", row.transform, "Idle", 13, Ink, FontStyles.Normal), 0, 24, 1f);
            Size(Text("Meta", row.transform, "", 12, Quiet, FontStyles.Normal), 0, 24, 1.5f);
        }

        static void HealthRow(Transform list)
        {
            var row = Row("HealthRowTemplate", list, 30);
            var hl = row.AddComponent<HorizontalLayoutGroup>();
            hl.spacing = 8; hl.childAlignment = TextAnchor.MiddleLeft;
            hl.childControlWidth = true; hl.childControlHeight = true;
            hl.childForceExpandWidth = false; hl.childForceExpandHeight = false;

            Size(Text("Label", row.transform, "Check", 15, Ink, FontStyles.Bold), 0, 24, 1.5f);
            Size(Text("Sub", row.transform, "", 12, Quiet, FontStyles.Normal), 0, 24, 2f);
            var status = Text("Status", row.transform, "OK", 13, Ink, FontStyles.Bold);
            status.GetComponent<TextMeshProUGUI>().alignment = TextAlignmentOptions.Right;
            Size(status, 0, 24, 1f);
        }

        // No layout group on this row: DashboardController drives BarFill's anchors directly.
        static void SprintRow(Transform list)
        {
            var row = Row("SprintRowTemplate", list, 44);

            var name = Text("Name", row.transform, "Sprint", 14, Ink, FontStyles.Bold);
            Stretch(name, 0f, 0.55f, 0.45f, 1f);
            var tag = Text("Tag", row.transform, "Planned", 12, Quiet, FontStyles.Normal);
            Stretch(tag, 0.45f, 0.55f, 0.82f, 1f);
            var pct = Text("Pct", row.transform, "0%", 13, Ink, FontStyles.Bold);
            pct.GetComponent<TextMeshProUGUI>().alignment = TextAlignmentOptions.Right;
            Stretch(pct, 0.82f, 0.55f, 1f, 1f);
            var desc = Text("Desc", row.transform, "", 11, Quiet, FontStyles.Normal);
            Stretch(desc, 0f, 0.22f, 1f, 0.55f);

            var track = NewUI("BarTrack", row.transform);
            AddImage(track, BarTrack, raycast: false);
            Stretch(track, 0f, 0f, 1f, 0.14f);

            var fill = NewUI("BarFill", row.transform); // after the track, so it draws on top
            var img = AddImage(fill, Ink, raycast: false);
            img.type = Image.Type.Simple;
            Stretch(fill, 0f, 0f, 0f, 0.14f); // the controller sets anchorMax.x to pct/100
        }

        static GameObject Row(string name, Transform list, float height)
        {
            var row = NewUI(name, list);
            var le = row.AddComponent<LayoutElement>();
            le.minHeight = height; le.preferredHeight = height;
            return row;
        }

        // ---- Low-level helpers ------------------------------------------------------

        static GameObject NewUI(string name, Transform parent)
        {
            var go = new GameObject(name, typeof(RectTransform));
            go.layer = LayerMask.NameToLayer("UI");
            go.transform.SetParent(parent, false);
            return go;
        }

        static Image AddImage(GameObject go, Color color, bool raycast)
        {
            var img = go.AddComponent<Image>();
            img.color = color;
            img.raycastTarget = raycast;
            return img;
        }

        static GameObject Text(string name, Transform parent, string words, float size, Color color, FontStyles style)
        {
            var go = NewUI(name, parent);
            var t = go.AddComponent<TextMeshProUGUI>();
            t.text = words;
            t.fontSize = size;
            t.enableAutoSizing = true;      // shrink instead of overflowing on small screens
            t.fontSizeMin = Mathf.Min(10f, size);
            t.fontSizeMax = size;
            t.color = color;
            t.fontStyle = style;
            t.alignment = TextAlignmentOptions.MidlineLeft;
            t.textWrappingMode = TextWrappingModes.NoWrap;
            t.overflowMode = TextOverflowModes.Ellipsis;
            t.raycastTarget = false;
            return go;
        }

        static void Stretch(GameObject go, float x0, float y0, float x1, float y1)
        {
            var rt = (RectTransform)go.transform;
            rt.anchorMin = new Vector2(x0, y0);
            rt.anchorMax = new Vector2(x1, y1);
            rt.offsetMin = Vector2.zero;
            rt.offsetMax = Vector2.zero;
        }

        static GameObject Size(GameObject go, float width, float height, float flexWidth)
        {
            var le = go.AddComponent<LayoutElement>();
            if (width > 0) { le.minWidth = width; le.preferredWidth = width; }
            le.minHeight = height; le.preferredHeight = height;
            le.flexibleWidth = flexWidth;
            return go;
        }

        static int SiblingIndexOf(Transform parent, params string[] names)
        {
            int best = -1;
            foreach (var n in names)
            {
                var c = parent.Find(n);
                if (c != null && (best < 0 || c.GetSiblingIndex() < best)) best = c.GetSiblingIndex();
            }
            return best;
        }
    }
}
#endif
