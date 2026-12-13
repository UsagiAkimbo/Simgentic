# Room Building Starter Kit → Unity 6 / URP 17 / WebGL (Simgentic port)

The kit (Asset Store, 2021, URP 7–10, legacy input) builds the Rooms district: users draw a room's
blueprint, add a door, confirm, and a single-function agent moves in (`unity-bridge/AgentRoomsDirector.cs`).
It was imported from `Install URP Assets.unitypackage` **without** its ProjectSettings and bundled
TextMesh Pro (they would overwrite the project's input, layers, graphics and build settings).

Patched copies of every changed kit file live in `unity-kit/RoomBuildingStarterKit/` (gitignored:
the kit's license doesn't allow public redistribution). After re-importing the kit, copy that folder
over `Assets/RoomBuildingStarterKit/` and run **Tools ▸ Simgentic ▸ Rooms ▸ Build Rooms Scene**.

## What changed, and why

| Area | Change |
|---|---|
| Layers | The kit's prefabs store layer numbers, so its 11 layers must sit in slots 8–18 (Floor, Wall, Tile, Furniture, Door, Scene, Outline, Selectable, OfficeDoor, UnLockableObject, MeshCombine). **Tools ▸ Simgentic ▸ Rooms ▸ Set Up Kit Layers** fills them (only empty slots). |
| Assemblies | `RoomBuildingStarterKit.asmdef` (runtime) and `RoomBuildingStarterKit.Editor.asmdef`: the kit compiles on its own, and `link.xml` keeps it whole in IL2CPP builds (its save events are found by method name through reflection). |
| Outline (URP 17) | `OutlineRenderPassFeature` rewritten for the Render Graph (`RecordRenderGraph`): mask pass, horizontal blur, vertical blur + composite, textures passed by property block. Same class, settings and shader, so the kit's renderer asset still works. The old `Configure/Execute/cameraColorTarget` API no longer exists. |
| Input System | The project uses the Input System only; the legacy `Input` class throws. New `LegacyInput` (a copy is in `docs/room-kit/LegacyInput.cs`) answers the old API from the Input System (touch = left mouse, two-finger pinch = scroll zoom); every `Input.` call in the kit now goes through it (7 files). |
| Event systems | The kit's scenes used `StandaloneInputModule` (legacy input). **Fix Kit Event Systems** swaps in `InputSystemUIInputModule` in its scenes and prefabs. |
| UI hit test | `UIMouseEventDetector` checked only the kit's own canvas; it now asks the EventSystem about every canvas, so taps on the Sims HUD don't also click the world. |
| Text (WebGL) | `LanguageManager` read `GameText.json` with `File` from StreamingAssets (not possible in a browser). It now loads a Resources TextAsset (`Resources/RoomBuildingStarterKit/GameText.json`); the Editor still prefers the Config copy. |
| Saves (WebGL) | `SaveHelper` wrote under `Application.dataPath` (read-only in a player). It now has `SaveOverride` / `LoadOverride` / `AutoLoadFile` hooks; Simgentic stores each household member's rooms in browser storage (PlayerPrefs → IndexedDB) and auto-loads them. `SaveLoader` honours `AutoLoadFile`; `ScreenCaptureController` skips its thumbnail files when a store is plugged in or in WebGL. |
| Settings | Resolution, screen mode, graphics quality and VSync settings applied themselves on start (`Screen.SetResolution` shrank the WebGL canvas; quality indices don't match this project). They now apply only in standalone builds of the kit. |

## Still to do

- Build size: the kit's textures and models add ~31 MB to the WebGL data file; compress or trim
  unused kit content (demo environment, post-processing profiles) before launch.
- Agent-specific room types (Secretary's office, clinic, HR office) as cosmetic variants of the
  kit's room prefabs; today any room type can house any agent.
- Saves on the web host (per member, across devices) instead of browser storage.
