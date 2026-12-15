using UnityEngine;

/// <summary>
/// Who is playing: the household member signed in on the web host (you, Dad, Mom...). The host
/// sends it with BridgeReceiver.SetMember; it keys each member's rooms and agents so their data
/// stays their own. Defaults to "owner" when Unity runs on its own (Editor, tests).
/// </summary>
public static class Household
{
    [System.Serializable] class MemberMsg { public string id; public string name; }

    // ---- Placed objects (app/api/objects, lib/deploy.ts) -------------------------------------
    // Objects the member has placed in agents' rooms, as "object:agent" (e.g. "telephone:secretary").
    // Placing one gives that agent an ability; AgentRoomsDirector shows it on the agent's desk.
    [System.Serializable] class PlacedItem { public string @object; public string agent; }
    [System.Serializable] class PlacedMsg { public PlacedItem[] items; }
    static readonly System.Collections.Generic.HashSet<string> placed = new System.Collections.Generic.HashSet<string>();
    public static event System.Action PlacedChanged;

    // Weather at home (the host's /api/weather, National Weather Service). Agents glance out the
    // window or up at the sky now and then and show it (AgentRoomsDirector).
    [System.Serializable]
    public class WeatherNow { public bool known; public int tempF = -999; public string summary = ""; public string icon = ""; public bool daytime = true; public string alert = ""; }
    public static WeatherNow Weather { get; private set; } = new WeatherNow();
    public static void SetWeatherJson(string json)
    {
        try { Weather = JsonUtility.FromJson<WeatherNow>(json) ?? new WeatherNow(); }
        catch (System.Exception e) { Debug.LogWarning($"[Household] Weather unreadable: {e.Message}"); }
    }
    /// <summary>What an agent says when it looks outside, e.g. "72°F · Sunny"; empty when unknown.</summary>
    public static string WeatherLine()
    {
        var w = Weather;
        if (w == null || !w.known) return "";
        string t = w.tempF > -900 ? $"{w.tempF}°F" : "";
        string line = string.IsNullOrEmpty(t) ? w.summary : string.IsNullOrEmpty(w.summary) ? t : $"{t} · {w.summary}";
        return string.IsNullOrEmpty(w.alert) ? line : $"{line}\n{w.alert}";
    }
    public static bool HasObject(string obj, string agent) => placed.Contains(obj + ":" + agent);

    public static void SetPlacedJson(string json)
    {
        try
        {
            var m = JsonUtility.FromJson<PlacedMsg>(json);
            placed.Clear();
            if (m?.items != null) foreach (var i in m.items) if (i != null) placed.Add(i.@object + ":" + i.agent);
            PlacedChanged?.Invoke();
        }
        catch (System.Exception e) { Debug.LogWarning($"[Household] Bad placed objects: {e.Message}"); }
    }

    public static string MemberId { get; private set; } = "owner";
    public static string MemberName { get; private set; } = "You";
    public static event System.Action Changed;

    // ---- Rooms kept by the web host (app/api/rooms) ----------------------------------------------
    // The kit's save ("AutoSave") and who lives in which room, for the member below. When the
    // host has sent them, the Rooms district loads and saves through here (and the host stores
    // them server-side); without a host, AgentRoomsDirector falls back to browser storage.
    [System.Serializable] class RoomsMsg { public string member; public string save; public string occupants; public string defaults; }

    public static bool HostRooms { get; private set; }
    public static string RoomsMember { get; private set; } = "";
    public static string RoomsSave { get; set; } = "";
    public static string RoomsOccupants { get; set; } = "";
    /// <summary>Every agent kind's default room, hired or not: { rooms: [{ roomId, kind }] }.</summary>
    public static string RoomsDefaults { get; set; } = "";

    public static void SetRoomsJson(string json)
    {
        try
        {
            var m = JsonUtility.FromJson<RoomsMsg>(json);
            RoomsMember = m.member ?? "";
            RoomsSave = m.save ?? "";
            RoomsOccupants = m.occupants ?? "";
            RoomsDefaults = m.defaults ?? "";
            HostRooms = true;
        }
        catch (System.Exception e) { Debug.LogWarning($"[Household] Bad rooms message: {e.Message}"); }
    }

    /// <summary>Host rooms apply only to the member they were sent for.</summary>
    public static bool HostRoomsFor(string member) => HostRooms && RoomsMember == member;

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
