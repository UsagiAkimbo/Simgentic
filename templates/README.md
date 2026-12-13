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
