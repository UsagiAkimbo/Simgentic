using System.Runtime.InteropServices;
using UnityEngine;

/// <summary>
/// Unity → web host events for the HQ (Sims HUD): {"action": "...", "value": "..."} through
/// JS_OnUiEvent (SpriteAgentBridge.jslib) to window.spriteAgent.onUiEvent. Same channel as
/// UIOverlayController. Outside a WebGL player the event is only logged.
///
/// Actions sent today:
///   autonomy.set   pause | play | fast        (Sims speed buttons)
///   chat.open      &lt;claude.ai chat id&gt;       (pie menu: Reopen chat)
///   city.refresh   ""                         (main menu: refresh city data)
///   nav.classic    ""                         (main menu: back to the agent room, /)
/// </summary>
public static class HostBridge
{
#if UNITY_WEBGL && !UNITY_EDITOR
    [DllImport("__Internal")]
    private static extern void JS_OnUiEvent(string json);
#endif

    public static void Send(string action, string value = "")
    {
        string json = "{\"action\":\"" + Escape(action) + "\",\"value\":\"" + Escape(value) + "\"}";
#if UNITY_WEBGL && !UNITY_EDITOR
        try { JS_OnUiEvent(json); }
        catch (System.Exception e) { Debug.LogWarning($"[Host] JS_OnUiEvent failed: {e.Message}"); }
#else
        Debug.Log("[Host] " + json);
#endif
    }

    static string Escape(string s) => (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");
}
