namespace RoomBuildingStarterKit.Common
{
    using System;
    using System.Collections.Generic;
    using UnityEngine;
    using UnityEngine.InputSystem;

    /// <summary>
    /// Simgentic port: the kit was written for the legacy Input Manager, which this project has
    /// switched off (Active Input Handling = Input System). LegacyInput keeps the old API the kit
    /// calls (mousePosition, GetKey/GetKeyDown/GetKeyUp, GetMouseButton*, GetAxis) and answers it
    /// from the Input System. A touch counts as the left mouse button, so rooms can be built on a
    /// phone; a two-finger pinch drives "Mouse ScrollWheel" (zoom).
    /// </summary>
    public static class LegacyInput
    {
        private static readonly Dictionary<KeyCode, Key> KeyMap = new Dictionary<KeyCode, Key>();
        private static float lastPinch = -1f;
        private static int pinchFrame = -1;
        private static float pinchDelta;

        public static Vector3 mousePosition
        {
            get
            {
                var p = Pointer.current;
                return p != null ? (Vector3)p.position.ReadValue() : Vector3.zero;
            }
        }

        public static bool GetKey(KeyCode key) => Read(key, c => c.isPressed);

        public static bool GetKeyDown(KeyCode key) => Read(key, c => c.wasPressedThisFrame);

        public static bool GetKeyUp(KeyCode key) => Read(key, c => c.wasReleasedThisFrame);

        public static bool GetMouseButton(int button) => Read(MouseKey(button), c => c.isPressed);

        public static bool GetMouseButtonDown(int button) => Read(MouseKey(button), c => c.wasPressedThisFrame);

        public static bool GetMouseButtonUp(int button) => Read(MouseKey(button), c => c.wasReleasedThisFrame);

        public static float GetAxis(string axisName)
        {
            switch (axisName)
            {
                case "Mouse ScrollWheel":
                    var mouse = Mouse.current;
                    float y = mouse != null ? mouse.scroll.ReadValue().y : 0f;
                    // Legacy reports about ±0.1 per wheel notch.
                    float wheel = y > 0.01f ? 0.1f : y < -0.01f ? -0.1f : 0f;
                    return wheel + Pinch();
                case "Mouse X":
                    return Mouse.current != null ? Mouse.current.delta.ReadValue().x * 0.05f : 0f;
                case "Mouse Y":
                    return Mouse.current != null ? Mouse.current.delta.ReadValue().y * 0.05f : 0f;
                case "Horizontal":
                    return Axis(Key.A, Key.D, Key.LeftArrow, Key.RightArrow);
                case "Vertical":
                    return Axis(Key.S, Key.W, Key.DownArrow, Key.UpArrow);
                default:
                    return 0f;
            }
        }

        private static KeyCode MouseKey(int button) =>
            button == 1 ? KeyCode.Mouse1 : button == 2 ? KeyCode.Mouse2 : KeyCode.Mouse0;

        private static bool Read(KeyCode key, Func<UnityEngine.InputSystem.Controls.ButtonControl, bool> test)
        {
            switch (key)
            {
                case KeyCode.Mouse0:
                    // Pointer covers mouse, pen and the primary touch.
                    var p = Pointer.current;
                    if (Touchscreen.current != null && Touchscreen.current.touches.Count > 1 && Touchscreen.current.touches[1].isInProgress)
                        return false; // two fingers: pinch, not a click
                    return p != null && test(p.press);
                case KeyCode.Mouse1:
                    return Mouse.current != null && test(Mouse.current.rightButton);
                case KeyCode.Mouse2:
                    return Mouse.current != null && test(Mouse.current.middleButton);
            }

            var kb = Keyboard.current;
            if (kb == null) return false;
            if (!KeyMap.TryGetValue(key, out var k))
            {
                if (!Enum.TryParse(key.ToString(), out k)) k = Key.None;
                if (key == KeyCode.Return) k = Key.Enter;
                KeyMap[key] = k;
            }
            return k != Key.None && test(kb[k]);
        }

        private static float Axis(Key neg, Key pos, Key negAlt, Key posAlt)
        {
            var kb = Keyboard.current;
            if (kb == null) return 0f;
            float v = 0f;
            if (kb[neg].isPressed || kb[negAlt].isPressed) v -= 1f;
            if (kb[pos].isPressed || kb[posAlt].isPressed) v += 1f;
            return v;
        }

        // Two-finger pinch → zoom, in "scroll wheel" units (spread = zoom in).
        private static float Pinch()
        {
            if (pinchFrame == Time.frameCount) return pinchDelta;
            pinchFrame = Time.frameCount;
            pinchDelta = 0f;
            var ts = Touchscreen.current;
            if (ts == null || ts.touches.Count < 2 || !ts.touches[0].isInProgress || !ts.touches[1].isInProgress)
            {
                lastPinch = -1f;
                return 0f;
            }
            float d = Vector2.Distance(ts.touches[0].position.ReadValue(), ts.touches[1].position.ReadValue());
            if (lastPinch > 0f) pinchDelta = (d - lastPinch) / Mathf.Max(1f, Screen.dpi > 0 ? Screen.dpi : 160f) * 0.5f;
            lastPinch = d;
            return pinchDelta;
        }
    }
}
