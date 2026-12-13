using UnityEngine;

/// <summary>
/// Who is playing: the household member signed in on the web host (you, Dad, Mom...). The host
/// sends it with BridgeReceiver.SetMember; it keys each member's rooms and agents so their data
/// stays their own. Defaults to "owner" when Unity runs on its own (Editor, tests).
/// </summary>
public static class Household
{
    [System.Serializable] class MemberMsg { public string id; public string name; }

    public static string MemberId { get; private set; } = "owner";
    public static string MemberName { get; private set; } = "You";
    public static event System.Action Changed;

    public static void SetMemberJson(string json)
    {
        try
        {
            var m = JsonUtility.FromJson<MemberMsg>(json);
            Set(m.id, m.name);
        }
        catch (System.Exception e) { Debug.LogWarning($"[Household] Bad member: {e.Message}"); }
    }

    public static void Set(string id, string name)
    {
        if (string.IsNullOrEmpty(id)) return;
        // Keys go into storage names: keep them to safe characters.
        var safe = new System.Text.StringBuilder();
        foreach (var c in id) if (char.IsLetterOrDigit(c) || c == '-' || c == '_') safe.Append(c);
        if (safe.Length == 0) return;
        MemberId = safe.ToString();
        MemberName = string.IsNullOrEmpty(name) ? MemberId : name;
        Changed?.Invoke();
    }
}
