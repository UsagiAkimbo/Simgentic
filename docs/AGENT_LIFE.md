# Agent life: default rooms, meetings, and growth

Three systems layered on the agent pipeline (`lib/pipeline`, see the launch plan).

## 1. Hire an agent → a furnished default room

- A household member with no agents is asked to **choose an agent type** (`components/AgentPicker.tsx`). The map's **+ Hire an agent** opens the same picker later.
- Hiring merges that kind's default room (`templates/rooms/<kind>.json`, a Room Building Starter Kit save holding one room) into the member's kit save and moves the agent in (`lib/rooms.ts`, `app/api/rooms`). Each kind's room sits on its own spot of the office floor, so all three fit side by side. If the member has built over that spot, hiring explains and they build a room themselves.
- Rooms are now stored **per member on the server**: Unity sends `rooms.save` / `rooms.occupants` when they change and receives them back with `SetRooms` before the Rooms scene loads. Without the host (Editor), browser PlayerPrefs is still the fallback.
- Templates were built in the Editor with the kit's own tools (Play the Rooms scene, build, then **Tools ▸ Simgentic ▸ Rooms ▸ Debug: Export Editor Rooms** → `Logs/rooms-save.json`; split one room per file). Room sizes: Secretary 16 tiles, Health Aide 52, HR Generalist 92. The Health Aide's room has no furniture yet.

## 2. The Agency meeting room

- Tap the meeting room on an Agency floor (or **Call a meeting…** on an agent) → `components/MeetingRoomPanel.tsx`.
- The owner gives the whole Agency a **goal**. The lead plans one assignment per agent with a part to play, in rounds (`lib/pipeline/agency.ts`); round 2 receives what round 1 delivered. Each assignment runs as an ordinary work order at that agent's trust rung, then the lead writes **minutes**.
- **Autonomy**, per Agency with a per-goal override ("Default" or a level):
  - *Hands-on*: you confirm the plan, and each agent restates its assignment to you.
  - *Plan first* (default): you confirm the plan; agents then work.
  - *Go*: work starts as soon as the lead plans.
  One-way actions always wait for approval, at every level.

## 3. Agent life: needs, activities, growth (`lib/growth`)

| Need | Falls with | Restored by | What happens |
|---|---|---|---|
| Energy | work done, time awake | **Sleep** | rest (free when there's nothing new) |
| Memory | finished work not yet slept on | **Sleep** | rewrites the agent's notes about the owner; draws up to 2 lessons from failed checks, corrections, rejections |
| Practice | time since last drill; a weak check | **Play** | a realistic drill aimed at the weakest check, graded like real work; a failure becomes a lesson |
| Teamwork | time since last huddle (agents with teammates) | **Huddle** | two teammates agree what each needs from the other in a handoff |

- Nothing retrains a model. Agents rewrite their own **notes, lessons and working agreements**, and these are fed into every work order and meeting they take part in.
- Every lesson is screened by a reviewer (general, consistent with the checks, never loosens a check or a one-way door). **Trust ladder**: rung 1 → each lesson waits for the owner; rung 2+ → it applies once the reviewer passes it. The agent's **Memory** tab shows everything, with approve, reject, delete and forget.
- Activities run **only while the city is open, visible, and the clock is on Play or Fast** (`app/hq/page.tsx`, every 90 s, or 45 s on Fast), one at a time, for the neediest agent.
- The household's **daily growth budget** (menu ▸ Agent life & budget; slider $0.25 to $10, owner only) caps what activities may spend per UTC day. Work orders and meetings you start yourself don't count against it.
- Unity shows it: agents walk to a spot (bed corner, whiteboard, meeting table, or toward their teammate) with a tag, a notice says what they learned, and profiles show Energy, Memory, Practice and Teamwork (`unity-bridge/AgentLife.cs`, `StageRunner.cs`).

Storage (local disk, like the rest of `.data`): `members/<m>/rooms.json`, `members/<m>/growth/<agent>.json`, `members/<m>/work/goals/`, `members/<m>/work/agencies.json`, `growth-budget.json`.
