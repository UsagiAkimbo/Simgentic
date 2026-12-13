# Simgentic templates

Plain JSON that decides how every project floor is staffed. Edit freely; then re-run:

    node scripts/import-claude-export.mjs   # export → .data/city-manifest.json
    node scripts/plan-agencies.mjs          # templates + export → firm and roster per floor

## Layers

| File | What it holds | Used for |
| --- | --- | --- |
| `functions.json` | The kinds of work a project needs, each with keywords | Scoring a project's function profile |
| `skills.json` | What an agent can actually do, and what will implement it | Desk computers, role cards, the backend tool list |
| `roles.json` | Office slots (lead, researcher, two specialists, reviewer, archivist) and role templates with O*NET hints | Who sits where, and which pipeline stages they own |
| `industries.json` | Firm types: consulting/staffing firms per industry, each with an IRS business code and a roster | Turning a project into an Agency |
| `objects.json` | Interactable office objects: desk items per agent, rooms for the whole Agency | What tapping something in the office opens |

## How a project becomes an Agency

1. **Functions.** Keywords from `functions.json` are matched against the project's name (x3),
   description and instructions (x2), knowledge doc names and linked chat titles (x1), and lightly
   against knowledge doc and memory text (x0.15).
2. **Industry.** Each firm type in `industries.json` scores `sum(signal × function score)`. The best
   wins; weak evidence falls back to Management Consulting.
3. **Roster.** The industry fills the lead, researcher, reviewer and archivist seats with its own
   titles; the two specialist desks go to its specialists that best match the function profile.
4. **Overrides.** `.data/agency-overrides.json` (private) pins a project to an industry by name or id.

## Sources

- Industry codes: IRS Instructions for Schedule C (Form 1040) (2026), Principal Business or
  Professional Activity Codes (NAICS-based). Labels in `industries.json` are shortened. Every firm
  also carries 561300 Employment services, since each Agency staffs agents.
- Role codes: `onet` values are hints toward O*NET-SOC occupations for later enrichment from the
  O*NET database (CC BY 4.0, U.S. Department of Labor). Verify each code against the database
  before relying on it, and credit the database version when importing from it.

## The Sims layer (Commerce district and the HUD)

- `venues.json`: the Commerce district's venues. Every regular conversation (a chat outside any
  Project) becomes a coworker Sim who hangs out at the venue that fits its topic. `prefab` is the
  MobileCity shop the Unity builder places.
- `traits.json`: Sims-style traits. Each has a `drive`: how much the Sim roams between venues, how
  often it chats with neighbours, how fast it walks, and which idle animations it prefers.
- `needs.json`: the needs bars, translated. Agents: Energy (budget left), Focus (open briefs),
  Knowledge (docs), Memory (memory files), Social (chat recency), Trust (trust-ladder rung, not
  counted in mood). Coworkers: Social, Fun, Depth, Energy. Plus the moods (plumbob colours), the
  trust rungs and the household budget.

Pipeline: `npm run city:classify` (Claude casts each coworker: venue, two traits, nickname,
occupation, topic → `.data/coworker-classifications.json`), then `npm run city:plan`
(`plan-sims.mjs` computes needs, moods, friendship and the household into the manifest). Without
Claude's casting, a local fallback picks venues from title keywords and traits from a hash.

HUD translations: Simoleons are API spend against the budget (linked billing); the speed buttons
set agent autonomy (pause: agents never act; play: they act when asked; fast: free will within
their trust level, one-way doors still wait for you); Live is the city, Buy is the catalog of
skills and office objects, Build is the Claude Code construction site (next).
