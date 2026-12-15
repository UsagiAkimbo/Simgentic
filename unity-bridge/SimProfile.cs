using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// What the Sims HUD shows for the selected Sim: name, mood, needs, traits/skills, career and
/// relationships. Built from the city manifest (scripts/plan-sims.mjs) for an Agency agent or a
/// Commerce coworker, so the HUD never has to know which kind it is looking at.
/// </summary>
public class SimProfile
{
    public SimAgent.Kind kind;
    public string id;
    public string name;
    public string subtitle;
    public string mood = "Fine";
    public Color moodColor = new Color(0.36f, 0.82f, 0.44f);
    public string moodReason = "";
    public Color color = Color.gray;
    public TowerFloors.Need[] needs = new TowerFloors.Need[0];

    public struct Line { public string icon, label, detail; public float value; }
    public readonly List<Line> traits = new List<Line>();       // "Traits" tab (coworkers) / "Skills" tab (agents)
    public readonly List<Line> career = new List<Line>();
    public readonly List<Line> relationships = new List<Line>();
    public string traitsTabName = "Traits";

    // Coworker extras
    public string chatId;
    public string venueId;

    // Agent extras
    public int floor;
    public string slot;

    // Room agents (single-function agents in the Rooms district)
    public string agentKind;
    public bool standby;          // a room agent nobody has hired: grey, uses no AI, tap to hire
    public string roomId;
    public string[] actions = new string[0];

    public static Color ParseColor(string hex, Color fallback)
    {
        return !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : fallback;
    }

    // ---- Agency agent -------------------------------------------------------------------------

    public static SimProfile ForAgent(TowerFloors.Floor f, TowerFloors.Seat seat, TowerFloors.CityManifest m)
    {
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = $"{f.floor}:{seat.slot}",
            name = seat.title,
            subtitle = string.IsNullOrEmpty(f.firm) ? f.name : f.firm,
            mood = string.IsNullOrEmpty(f.mood) ? "Fine" : f.mood,
            moodColor = ParseColor(f.moodColor, new Color(0.36f, 0.82f, 0.44f)),
            moodReason = f.moodReason ?? "",
            color = FloorInterior.SlotColor(seat.slot),
            needs = f.needs ?? new TowerFloors.Need[0],
            floor = f.floor,
            slot = seat.slot,
            traitsTabName = "Skills",
        };
        if (seat.skills != null)
            foreach (var s in seat.skills) p.traits.Add(new Line { icon = "►", label = s, detail = "Level 1", value = 0.1f });
        if (p.traits.Count == 0) p.traits.Add(new Line { icon = "·", label = "No skills yet", detail = "" });

        string rung = string.IsNullOrEmpty(f.trustTitle) ? "Observer" : f.trustTitle;
        int rungs = m?.catalog?.trustRungs != null && m.catalog.trustRungs.Length > 0 ? m.catalog.trustRungs.Length : 5;
        p.career.Add(new Line { icon = "■", label = seat.title, detail = f.firm ?? "" });
        p.career.Add(new Line { icon = "▲", label = $"Trust level {Mathf.Max(1, f.trustRung)}: {rung}", detail = "Promotions come from reviewed work.", value = Mathf.Max(1, f.trustRung) / (float)rungs });
        if (!string.IsNullOrEmpty(f.firmType)) p.career.Add(new Line { icon = "§", label = f.firmType, detail = $"IRS business code {f.irsCode}" });
        p.career.Add(new Line { icon = "⌂", label = $"Floor {f.floor} · {f.name}", detail = $"{f.docs} docs · {f.memoryFiles} memory files · {f.chats} chats" });

        // Relationships: you, then the rest of the team.
        var you = NeedValue(f.needs, "social");
        p.relationships.Add(new Line { icon = "♥", label = "You", detail = "Boss", value = Mathf.Max(0.2f, you) });
        if (f.roster != null)
            foreach (var other in f.roster)
                if (other.slot != seat.slot)
                    p.relationships.Add(new Line { icon = "●", label = other.title, detail = "Colleague", value = 0.5f });
        return p;
    }

    // ---- Commerce coworker ------------------------------------------------------------------------

    public static SimProfile ForCoworker(TowerFloors.Coworker c, TowerFloors.CityManifest m, IList<TowerFloors.Coworker> neighbours)
    {
        var venue = FindVenue(m, c.venueId);
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Coworker,
            id = c.id,
            chatId = c.id,
            venueId = c.venueId,
            name = string.IsNullOrEmpty(c.nickname) ? c.title : c.nickname,
            subtitle = string.IsNullOrEmpty(c.occupation) ? "Regular" : c.occupation,
            mood = string.IsNullOrEmpty(c.mood) ? "Fine" : c.mood,
            moodColor = ParseColor(c.moodColor, new Color(0.36f, 0.82f, 0.44f)),
            moodReason = c.moodReason ?? "",
            color = ParseColor(venue?.color, Color.gray),
            needs = c.needs ?? new TowerFloors.Need[0],
            traitsTabName = "Traits",
        };
        if (c.traits != null)
            foreach (var t in c.traits)
            {
                var def = FindTrait(m, t);
                p.traits.Add(new Line { icon = def?.icon ?? "♦", label = def?.label ?? t, detail = "" });
            }
        if (!string.IsNullOrEmpty(c.topic)) p.traits.Add(new Line { icon = "►", label = "Talks about", detail = c.topic });

        p.career.Add(new Line { icon = "■", label = p.subtitle, detail = venue != null ? $"Regular at {venue.name}" : "" });
        p.career.Add(new Line { icon = "►", label = $"Chat: {c.title}", detail = $"{c.messages} messages" });
        string since = !string.IsNullOrEmpty(c.createdAt) && c.createdAt.Length >= 10 ? c.createdAt.Substring(0, 10) : "?";
        p.career.Add(new Line { icon = "○", label = $"Met {since}", detail = c.daysSince == 0 ? "Last seen today" : $"Last seen {c.daysSince} days ago" });

        p.relationships.Add(new Line { icon = "♥", label = "You", detail = FriendLabel(c.friendship), value = c.friendship });
        if (neighbours != null)
        {
            int n = 0;
            foreach (var o in neighbours)
            {
                if (o == c || o.venueId != c.venueId) continue;
                p.relationships.Add(new Line { icon = "●", label = string.IsNullOrEmpty(o.nickname) ? o.title : o.nickname, detail = "Fellow regular", value = 0.35f });
                if (++n >= 5) break;
            }
        }
        return p;
    }

    // ---- Room agent (single-function, lives in one room) --------------------------------------------

    public static SimProfile ForRoomAgent(TowerFloors.AgentKindDef k, string roomId, int tiles, TowerFloors.Household household)
    {
        float energy = household == null || household.spentUsd < 0f ? 1f : Mathf.Clamp01(1f - household.spentUsd / Mathf.Max(1f, household.budgetUsd));
        float space = Mathf.Clamp01(tiles / 12f);
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = $"room:{roomId}",
            name = k.title,
            subtitle = $"{Household.MemberName}'s {k.title.ToLowerInvariant()}",
            color = ParseColor(k.color, Color.gray),
            agentKind = k.id,
            roomId = roomId,
            actions = k.actions ?? new string[0],
            traitsTabName = "Skills",
            needs = new[]
            {
                new TowerFloors.Need { id = "energy", label = "Energy", value = energy },
                new TowerFloors.Need { id = "focus", label = "Focus", value = 1f },
                new TowerFloors.Need { id = "comfort", label = "Comfort", value = Mathf.Max(0.25f, space) },
                new TowerFloors.Need { id = "social", label = "Social", value = 0.6f },
                new TowerFloors.Need { id = "trust", label = "Trust", value = 0.2f },
            },
        };
        float avg = (energy + 1f + Mathf.Max(0.25f, space) + 0.6f) / 4f;
        p.mood = space < 0.3f ? "Uncomfortable" : avg >= 0.75f ? "Inspired" : "Focused";
        p.moodReason = space < 0.3f ? "This room is a little cramped." : "Settled into the new room.";
        p.moodColor = space < 0.3f ? new Color(0.90f, 0.76f, 0.23f) : new Color(0.23f, 0.82f, 0.44f);
        if (k.skills != null) foreach (var s in k.skills) p.traits.Add(new Line { icon = "►", label = s, detail = "Level 1", value = 0.1f });
        p.career.Add(new Line { icon = "■", label = k.title, detail = k.tagline });
        p.career.Add(new Line { icon = "▲", label = "Trust level 1: Observer", detail = "Promotions come from reviewed work.", value = 0.2f });
        p.career.Add(new Line { icon = "⌂", label = $"Lives in a {tiles * 4} m² room", detail = "Rooms can join a suite, and suites a floor, as needs grow." });
        p.relationships.Add(new Line { icon = "♥", label = Household.MemberName, detail = "Boss", value = 0.5f });
        return p;
    }

    // ---- Construction district ----------------------------------------------------------------------

    public static Color SiteColor(string name)
    {
        switch (name)
        {
            case "blue": return new Color(0.31f, 0.62f, 0.95f);
            case "magenta": return new Color(0.88f, 0.38f, 0.78f);
            case "violet": return new Color(0.62f, 0.48f, 0.95f);
            case "green": return new Color(0.36f, 0.82f, 0.44f);
            case "red": return new Color(0.90f, 0.36f, 0.33f);
            case "orange": return new Color(0.96f, 0.58f, 0.22f);
            case "yellow": return new Color(0.95f, 0.80f, 0.25f);
            case "teal": return new Color(0.18f, 0.77f, 0.71f);
            default: return ParseColor(name, new Color(0.62f, 0.66f, 0.72f));
        }
    }

    public static string ShortDate(string iso) => !string.IsNullOrEmpty(iso) && iso.Length >= 10 ? iso.Substring(0, 10) : "?";

    /// <summary>How far along a job site is (0..1): activity and saved files, the way a building rises.</summary>
    public static float SiteProgress(TowerFloors.Site s) => Mathf.Clamp01(s.messages / 160f * 0.6f + s.files / 100f * 0.4f);

    public static int SiteFloors(TowerFloors.Site s) => 1 + Mathf.Clamp(s.messages / 20 + s.files / 25, 0, 9);

    public static SimProfile ForForeman(TowerFloors.Site s, int crews)
    {
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = "foreman:" + s.id,
            name = string.IsNullOrEmpty(s.foreman) ? "Foreman" : s.foreman,
            subtitle = $"Foreman · {s.name}",
            color = new Color(0.98f, 0.80f, 0.18f),
            traitsTabName = "Crew",
            mood = s.paused ? "Tense" : "Focused",
            moodReason = s.paused ? "The site is paused." : $"Running the {s.name} site.",
            moodColor = s.paused ? new Color(0.90f, 0.33f, 0.28f) : new Color(0.23f, 0.82f, 0.44f),
        };
        FillSite(p, s, crews);
        return p;
    }

    public static SimProfile ForCrew(TowerFloors.Crew c, TowerFloors.Site s, int index)
    {
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = "crew:" + c.id,
            name = $"Crew {index + 1}",
            subtitle = $"Session {ShortDate(c.startedAt)} · {c.turns} turns",
            color = new Color(0.96f, 0.52f, 0.16f),
            traitsTabName = "Job",
            mood = "Focused",
            moodReason = c.fromRoutine ? "Sent by a routine." : "On the job.",
            moodColor = new Color(0.23f, 0.82f, 0.44f),
            needs = new[]
            {
                new TowerFloors.Need { id = "effort", label = "Effort", value = Mathf.Clamp01(c.turns / 200f) },
                new TowerFloors.Need { id = "focus", label = "Focus", value = 1f },
                new TowerFloors.Need { id = "energy", label = "Energy", value = 1f },
            },
        };
        p.traits.Add(new Line { icon = "►", label = "Claude Code session", detail = $"Started {ShortDate(c.startedAt)}" });
        p.traits.Add(new Line { icon = "►", label = $"{c.turns} transcript turns", detail = c.fromRoutine ? "Started by a routine" : "Started by you" });
        if (s != null)
        {
            p.career.Add(new Line { icon = "■", label = $"Working at {s.name}", detail = $"Site assigned by time: the export doesn't link sessions to channels." });
            if (!string.IsNullOrEmpty(s.foreman)) p.relationships.Add(new Line { icon = "●", label = s.foreman, detail = "Foreman", value = 0.6f });
        }
        p.relationships.Add(new Line { icon = "♥", label = Household.MemberName, detail = "Client", value = 0.5f });
        return p;
    }

    public static SimProfile ForSite(TowerFloors.Site s, int crews)
    {
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = "site:" + s.id,
            name = s.name,
            subtitle = string.IsNullOrEmpty(s.topic) ? "Job site" : s.topic,
            color = SiteColor(s.color),
            traitsTabName = "Crew",
            mood = s.archived ? "Fine" : s.paused ? "Tense" : SiteProgress(s) > 0.6f ? "Inspired" : "Focused",
            moodReason = s.archived ? "Archived." : s.paused ? "Work is paused." : $"Last activity {ShortDate(s.lastActivity)}.",
            moodColor = s.paused ? new Color(0.90f, 0.33f, 0.28f) : new Color(0.23f, 0.82f, 0.44f),
        };
        FillSite(p, s, crews);
        return p;
    }

    static void FillSite(SimProfile p, TowerFloors.Site s, int crews)
    {
        p.needs = new[]
        {
            new TowerFloors.Need { id = "progress", label = "Progress", value = SiteProgress(s) },
            new TowerFloors.Need { id = "activity", label = "Activity", value = Mathf.Clamp01(s.messages / 100f) },
            new TowerFloors.Need { id = "materials", label = "Materials", value = Mathf.Clamp01(s.files / 60f) },
            new TowerFloors.Need { id = "memory", label = "Memory", value = Mathf.Clamp01(s.memoryFiles / 3f) },
        };
        p.traits.Add(new Line { icon = "●", label = string.IsNullOrEmpty(s.foreman) ? "No foreman" : s.foreman, detail = "Foreman (the channel's agent)" });
        p.traits.Add(new Line { icon = "●", label = $"{crews} crew{(crews == 1 ? "" : "s")}", detail = "Claude Code sessions" });
        p.career.Add(new Line { icon = "■", label = $"{SiteFloors(s)} floor{(SiteFloors(s) == 1 ? "" : "s")} built", detail = $"{s.messages} messages · {s.files} files saved" });
        p.career.Add(new Line { icon = "○", label = $"Broke ground {ShortDate(s.createdAt)}", detail = $"Last activity {ShortDate(s.lastActivity)}" });
        if (s.memoryFiles > 0) p.career.Add(new Line { icon = "►", label = $"{s.memoryFiles} memory file{(s.memoryFiles == 1 ? "" : "s")}", detail = "What the crew remembers" });
        p.relationships.Add(new Line { icon = "♥", label = Household.MemberName, detail = "Client", value = 0.6f });
    }

    public static SimProfile ForCrane(TowerFloors.Crane r)
    {
        float ok = r.runs > 0 ? r.succeeded / (float)r.runs : 1f;
        var p = new SimProfile
        {
            kind = SimAgent.Kind.Agent,
            id = "crane:" + r.id,
            name = r.name,
            subtitle = "Tower crane · scheduled routine",
            color = new Color(0.95f, 0.75f, 0.15f),
            traitsTabName = "Schedule",
            mood = !r.enabled ? "Bored" : r.runs == 0 ? "Fine" : ok >= 0.99f ? "Focused" : "Uncomfortable",
            moodReason = !r.enabled ? "Switched off." : r.runs == 0 ? "Waiting for its first run." : ok >= 0.99f ? "Every run succeeded." : "Some runs failed.",
            moodColor = !r.enabled ? new Color(0.90f, 0.76f, 0.23f) : ok >= 0.99f ? new Color(0.23f, 0.82f, 0.44f) : new Color(0.90f, 0.76f, 0.23f),
            needs = new[]
            {
                new TowerFloors.Need { id = "reliability", label = "Reliability", value = ok },
                new TowerFloors.Need { id = "workload", label = "Workload", value = Mathf.Clamp01(r.runs / 20f) },
            },
        };
        p.traits.Add(new Line { icon = "○", label = CronText(r.cron, r.runOnceAt), detail = string.IsNullOrEmpty(r.cron) ? "" : $"cron {r.cron} (UTC)" });
        p.traits.Add(new Line { icon = "►", label = r.enabled ? "Enabled" : "Disabled", detail = "" });
        p.career.Add(new Line { icon = "■", label = $"{r.runs} run{(r.runs == 1 ? "" : "s")}, {r.succeeded} succeeded", detail = string.IsNullOrEmpty(r.lastRunAt) ? "Never run" : $"Last run {ShortDate(r.lastRunAt)}: {r.lastStatus}" });
        if (!string.IsNullOrEmpty(r.foreman)) p.relationships.Add(new Line { icon = "●", label = r.foreman, detail = "Operator", value = 0.6f });
        return p;
    }

    /// <summary>"43 9,15 * * *" → "Daily at 09:43 and 15:43 (UTC)". Plain cases only; otherwise the raw cron.</summary>
    public static string CronText(string cron, string runOnceAt)
    {
        if (string.IsNullOrEmpty(cron)) return string.IsNullOrEmpty(runOnceAt) ? "No schedule" : $"Once, {ShortDate(runOnceAt)}";
        var f = cron.Trim().Split(' ');
        if (f.Length == 5 && f[2] == "*" && f[3] == "*" && int.TryParse(f[0], out int min))
        {
            var hours = f[1].Split(',');
            var times = new List<string>();
            foreach (var h in hours) if (int.TryParse(h, out int hh)) times.Add($"{hh:00}:{min:00}");
            if (times.Count == hours.Length && times.Count > 0)
            {
                string when = string.Join(" and ", times);
                string days = f[4] == "*" ? "Daily" : f[4] == "1-5" ? "Weekdays" : $"Days {f[4]}";
                return $"{days} at {when} (UTC)";
            }
        }
        return $"Schedule {cron}";
    }

    public static string FriendLabel(float v) =>
        v >= 0.8f ? "Best friend" : v >= 0.55f ? "Good friend" : v >= 0.3f ? "Friend" : v >= 0.1f ? "Acquaintance" : "Stranger";

    static float NeedValue(TowerFloors.Need[] needs, string id)
    {
        if (needs == null) return 0f;
        foreach (var n in needs) if (n.id == id) return n.value;
        return 0f;
    }

    public static TowerFloors.VenueDef FindVenue(TowerFloors.CityManifest m, string id)
    {
        if (m?.catalog?.venues == null) return null;
        foreach (var v in m.catalog.venues) if (v.id == id) return v;
        return null;
    }

    public static TowerFloors.TraitDef FindTrait(TowerFloors.CityManifest m, string id)
    {
        if (m?.catalog?.traits == null) return null;
        foreach (var t in m.catalog.traits) if (t.id == id) return t;
        return null;
    }
}
