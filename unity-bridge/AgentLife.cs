using System;
using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// Agent life in the city (lib/growth on the host): need bars and the activities agents do
/// between work orders.
///
///   Needs (0 urgent … 1 fine): Energy and Memory (restored by Sleep: sorting recent work into
///   notes and lessons), Practice (Play: a drill on their weakest check), Teamwork (Huddle:
///   agreeing with a teammate what each needs in a handoff).
///
/// The host decides what runs and when (only while the city is open and the clock isn't
/// paused) and tells Unity:
///   BridgeReceiver.SetAgentNeeds    { agents: [{ agentId, energy, memory, practice, teamwork }] }
///   BridgeReceiver.SetAgentActivity { agentId, activity, partner, phase: "start"|"done", summary }
/// StageRunner walks the Sim to a fitting spot and shows a tag; profiles show the needs.
/// </summary>
public static class AgentLife
{
    [Serializable] public class NeedsMsg { public string agentId; public float energy = 1, memory = 1, practice = 1, teamwork = -1; }
    [Serializable] class NeedsList { public NeedsMsg[] agents; }
    [Serializable] public class ActivityMsg { public string agentId, activity, partner, phase, summary; }

    static readonly Dictionary<string, NeedsMsg> needs = new Dictionary<string, NeedsMsg>();

    /// <summary>The needs the host last sent for this agent ("kind:secretary"), if any.</summary>
    public static bool TryNeeds(string agentId, out NeedsMsg n) => needs.TryGetValue(agentId, out n);

    public static void SetNeedsJson(string json)
    {
        try
        {
            var list = JsonUtility.FromJson<NeedsList>(json);
            if (list?.agents == null) return;
            foreach (var n in list.agents) if (!string.IsNullOrEmpty(n.agentId)) needs[n.agentId] = n;
            var shown = SimSelection.Current;
            if (shown != null && shown.Profile != null && Decorate(shown.Profile)) SimsHud.Instance?.ShowSim(shown.Profile);
        }
        catch (Exception e) { Debug.LogWarning($"[Life] Bad needs: {e.Message}"); }
    }

    /// <summary>Put the agent's life needs on its profile (if the host has sent them). True if changed.</summary>
    public static bool Decorate(SimProfile p)
    {
        var id = StageRunner.AgentIdOf(p);
        if (id == null || !needs.TryGetValue(id, out var n)) return false;
        var list = new List<TowerFloors.Need>
        {
            new TowerFloors.Need { id = "energy", label = "Energy", value = n.energy },
            new TowerFloors.Need { id = "memory", label = "Memory", value = n.memory },
            new TowerFloors.Need { id = "practice", label = "Practice", value = n.practice },
        };
        if (n.teamwork >= 0f) list.Add(new TowerFloors.Need { id = "teamwork", label = "Teamwork", value = n.teamwork });
        p.needs = list.ToArray();
        float low = Mathf.Min(n.energy, Mathf.Min(n.memory, n.practice));
        if (n.teamwork >= 0f) low = Mathf.Min(low, n.teamwork);
        if (low < 0.25f)
        {
            p.mood = n.energy == low || n.memory == low ? "Tired" : n.practice == low ? "Rusty" : "Out of sync";
            p.moodReason = n.memory == low ? "Lots of recent work to sleep on." : n.energy == low ? "Needs a rest." : n.practice == low ? "Hasn't practised in a while." : "Hasn't caught up with the team.";
            p.moodColor = new Color(0.95f, 0.40f, 0.35f);
        }
        else if (low < 0.5f)
        {
            p.mood = "Fine"; p.moodReason = "Could use a break soon."; p.moodColor = new Color(0.90f, 0.76f, 0.23f);
        }
        else
        {
            p.mood = "Inspired"; p.moodReason = "Rested, practised and in step with the team."; p.moodColor = new Color(0.36f, 0.82f, 0.44f);
        }
        return true;
    }

    public static void ApplyActivityJson(string json)
    {
        ActivityMsg m;
        try { m = JsonUtility.FromJson<ActivityMsg>(json); } catch (Exception e) { Debug.LogWarning($"[Life] Bad activity: {e.Message}"); return; }
        if (m == null || string.IsNullOrEmpty(m.agentId)) return;
        var hud = SimsHud.Instance;
        if (m.phase == "done" && hud != null && !string.IsNullOrEmpty(m.summary))
        {
            hud.Notify(m.activity == "sleep" ? "A good night's sleep" : m.activity == "study" ? "At the library" : m.activity == "play" ? "At the gym" : "Coffee with a teammate", m.summary, new Color(0.62f, 0.55f, 0.95f));
        }
        // In the town, the routine already walked them there (AgentRoomsDirector.Routine); only
        // the desktop city's activities move the agent to a station.
        if (AgentRoomsDirector.Instance != null && m.phase == "done") return;
        StageRunner.ApplyActivity(m);
        // A huddle has two people: the partner joins in.
        if (m.activity == "huddle" && !string.IsNullOrEmpty(m.partner))
            StageRunner.ApplyActivity(new ActivityMsg { agentId = m.partner, activity = "huddle", partner = m.agentId, phase = m.phase, summary = "" });
    }
}
