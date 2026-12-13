// SimgenticWebGLBuild.cs — sync bridge scripts from the Agent repo and build WebGL into it.
//
// Editor-only (lives under an Editor/ folder). Menu: Tools ▸ Simgentic.
//
//   Sync Bridge Scripts      copies <repo>/unity-bridge/*.cs  → Assets/Scripts/
//                                   <repo>/unity-bridge/*.jslib → Assets/Plugins/WebGL/
//                                   <repo>/unity-editor/*.cs  → Assets/Editor/Simgentic/ (these tools)
//   Check Bridge Scripts     logs which files differ (no changes)
//   Build WebGL to Repo      refuses to run while any copy is stale, builds the enabled
//                            scenes to Builds/WebGL/sprite-agent, then copies the four
//                            sprite-agent.* files into <repo>/public/unity/Build/
//   Set Repo Path...         where the Agent repo lives (default C:\Projects\Agent)
//
// Why the stale check: unity-bridge/ in the repo is the source of truth, and a partial copy
// once silently regressed the keyboard-focus fix. A build from stale scripts now fails loudly.
// Sync changes scripts, so Unity must recompile before the build — they are separate steps.
#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace Simgentic.EditorTools
{
    public static class SimgenticWebGLBuild
    {
        const string RepoPathKey = "Simgentic.AgentRepoPath";
        const string DefaultRepoPath = @"C:\Projects\Agent";
        const string BuildName = "sprite-agent";
        const string ScriptsDir = "Assets/Scripts";
        const string JslibDir = "Assets/Plugins/WebGL";
        const string EditorToolsDir = "Assets/Editor/Simgentic";

        static readonly string[] BuildFiles =
        {
            BuildName + ".loader.js",
            BuildName + ".data.unityweb",
            BuildName + ".framework.js.unityweb",
            BuildName + ".wasm.unityweb",
        };

        public static string RepoPath
        {
            get => EditorPrefs.GetString(RepoPathKey, DefaultRepoPath);
            set => EditorPrefs.SetString(RepoPathKey, value);
        }

        static string BridgeDir => Path.Combine(RepoPath, "unity-bridge");
        static string EditorSrcDir => Path.Combine(RepoPath, "unity-editor");
        static string RepoBuildDir => Path.Combine(RepoPath, "public", "unity", "Build");
        static string ProjectRoot => Path.GetDirectoryName(Application.dataPath);

        // ---- Menu --------------------------------------------------------------

        [MenuItem("Tools/Simgentic/Sync Bridge Scripts", priority = 10)]
        public static void SyncBridgeScripts()
        {
            if (!RepoReachable()) return;
            int copied = 0;
            foreach (var pair in BridgePairs())
            {
                if (FilesEqual(pair.src, pair.dst)) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(pair.dst));
                File.Copy(pair.src, pair.dst, true);
                Debug.Log($"[Simgentic] Synced {Path.GetFileName(pair.src)} -> {pair.dst}");
                copied++;
            }
            Debug.Log(copied == 0
                ? "[Simgentic] Bridge scripts already match the repo."
                : $"[Simgentic] Synced {copied} file(s) from {BridgeDir}. Unity will recompile.");
            if (copied > 0) AssetDatabase.Refresh();
        }

        [MenuItem("Tools/Simgentic/Check Bridge Scripts", priority = 11)]
        public static void CheckBridgeScripts()
        {
            if (!RepoReachable()) return;
            var stale = StaleFiles();
            if (stale.Count == 0) Debug.Log("[Simgentic] Bridge scripts match the repo.");
            else Debug.LogWarning("[Simgentic] Stale or missing in project: " + string.Join(", ", stale));
        }

        [MenuItem("Tools/Simgentic/Build WebGL to Repo", priority = 30)]
        public static void BuildWebGLToRepo()
        {
            if (!RepoReachable()) return;

            var stale = StaleFiles();
            if (stale.Count > 0)
            {
                Debug.LogError("[Simgentic] Build refused: bridge scripts differ from the repo (" +
                               string.Join(", ", stale) + "). Run Tools ▸ Simgentic ▸ Sync Bridge Scripts, " +
                               "let Unity recompile, then build again.");
                return;
            }
            if (EditorApplication.isCompiling)
            {
                Debug.LogError("[Simgentic] Build refused: Unity is still compiling. Try again when it finishes.");
                return;
            }

            var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
            if (scenes.Length == 0)
            {
                Debug.LogError("[Simgentic] Build refused: no enabled scenes in Build Settings.");
                return;
            }

            var dirty = Enumerable.Range(0, UnityEngine.SceneManagement.SceneManager.sceneCount)
                .Select(UnityEngine.SceneManagement.SceneManager.GetSceneAt)
                .Where(s => s.isDirty && scenes.Contains(s.path))
                .Select(s => s.name).ToList();
            if (dirty.Count > 0)
            {
                Debug.LogError("[Simgentic] Build refused: unsaved changes in " + string.Join(", ", dirty) +
                               ". Save the scene first so the build matches what you see.");
                return;
            }

            string outDir = Path.Combine(ProjectRoot, "Builds", "WebGL", BuildName);
            var options = new BuildPlayerOptions
            {
                scenes = scenes,
                locationPathName = outDir,
                target = BuildTarget.WebGL,
                targetGroup = BuildTargetGroup.WebGL,
                options = BuildOptions.None,
            };

            Debug.Log($"[Simgentic] Building WebGL ({scenes.Length} scene(s)) -> {outDir}");
            BuildReport report = BuildPipeline.BuildPlayer(options);
            var summary = report.summary;
            Debug.Log($"[Simgentic] Build {summary.result}: {summary.totalErrors} error(s), " +
                      $"{summary.totalWarnings} warning(s), {summary.totalSize / (1024 * 1024)} MB, " +
                      $"{summary.totalTime.TotalSeconds:F0}s");
            if (summary.result != BuildResult.Succeeded) return;

            CopyBuildToRepo(Path.Combine(outDir, "Build"));
        }

        [MenuItem("Tools/Simgentic/Set Repo Path...", priority = 50)]
        static void SetRepoPath()
        {
            string picked = EditorUtility.OpenFolderPanel("Simgentic Agent repo", RepoPath, "");
            if (string.IsNullOrEmpty(picked)) return;
            RepoPath = picked;
            Debug.Log("[Simgentic] Repo path set to " + picked);
        }

        // ---- Helpers -------------------------------------------------------------

        static void CopyBuildToRepo(string builtDir)
        {
            var missing = BuildFiles.Where(f => !File.Exists(Path.Combine(builtDir, f))).ToList();
            if (missing.Count > 0)
            {
                // Names depend on Player Settings (compression, name-files-as-hashes). Fail loudly
                // instead of shipping a half-replaced bundle that the loader can't find.
                Debug.LogError("[Simgentic] Build finished but expected files are missing: " +
                               string.Join(", ", missing) + ". Nothing was copied to the repo. " +
                               "Check WebGL compression (gzip + decompression fallback) and name-files-as-hashes (off).");
                return;
            }
            Directory.CreateDirectory(RepoBuildDir);
            foreach (var f in BuildFiles)
                File.Copy(Path.Combine(builtDir, f), Path.Combine(RepoBuildDir, f), true);
            Debug.Log($"[Simgentic] Copied {BuildFiles.Length} build files to {RepoBuildDir}");
        }

        static bool RepoReachable()
        {
            if (Directory.Exists(BridgeDir)) return true;
            Debug.LogError($"[Simgentic] Can't find {BridgeDir}. Use Tools ▸ Simgentic ▸ Set Repo Path...");
            return false;
        }

        static IEnumerable<(string src, string dst)> BridgePairs()
        {
            foreach (var src in Directory.GetFiles(BridgeDir, "*.cs"))
                yield return (src, Path.Combine(ProjectRoot, ScriptsDir, Path.GetFileName(src)));
            foreach (var src in Directory.GetFiles(BridgeDir, "*.jslib"))
                yield return (src, Path.Combine(ProjectRoot, JslibDir, Path.GetFileName(src)));
            if (Directory.Exists(EditorSrcDir))
                foreach (var src in Directory.GetFiles(EditorSrcDir, "*.cs"))
                    yield return (src, Path.Combine(ProjectRoot, EditorToolsDir, Path.GetFileName(src)));
        }

        static List<string> StaleFiles() =>
            BridgePairs().Where(p => !FilesEqual(p.src, p.dst)).Select(p => Path.GetFileName(p.src)).ToList();

        // Compare ignoring line-ending differences (the repo and Unity can disagree on CRLF).
        static bool FilesEqual(string a, string b)
        {
            if (!File.Exists(b)) return false;
            return Normalize(File.ReadAllText(a)) == Normalize(File.ReadAllText(b));
        }

        static string Normalize(string s) => s.Replace("\r\n", "\n").TrimEnd();
    }
}
#endif
