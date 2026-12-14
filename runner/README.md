# Simgentic runner

Gives your agents hands and eyes on your own PC: it runs Claude Code (the Claude Agent SDK) in
the project folders you list, for jobs you approved in Simgentic, and reports back. It only
calls out to your Simgentic site, so nothing has to reach into your PC.

## Set up (once)

1. In the Simgentic folder: `npm install`
2. `runner/runner.config.json` lists your folders (copy `runner.config.example.json`):
   ```json
   { "server": "http://localhost:3000",
     "workspaces": [ { "id": "roughriders", "name": "Roughriders", "path": "D:\\Unity Projects\\Roughriders" } ] }
   ```
   `server` is where your Simgentic site runs (your deployed address once it's online).
3. `.env.local` needs `RUNNER_TOKEN=...` (any long random string). The site checks it on every
   runner call, so a deployed site needs the same value in its environment.
4. Each project must be a **git** repository. The runner only edits projects under git, so
   every change sits on its own branch for you to review, merge or discard.

## Run

```
npm run runner
```

Leave it open while you want agents to read or work on your projects. In the city, each folder
is a job site in the construction district (tap it for **Claude Code jobs**), and in an Agency's
meeting room you can link the folder so the whole team can use it.

## What a job can do

| Job | What happens |
|---|---|
| Read the code | Read-only Claude Code session answers an agent's question. Nothing changes. |
| Work order | After you approve it: a new branch `simgentic/<date>-<title>`, Claude Code edits files, the runner commits on that branch. Your branch is untouched. |
| Merge / Discard | Your call on a finished work order: merge the branch into the one it started from, or delete it. |

Rules the runner enforces whatever a job says:

- A work order won't start if the project has uncommitted changes, or is still on an earlier
  job's branch (merge or discard that one first).
- Claude Code may read, search and edit files and run `git status/diff/log/show`. It can't
  commit, push, switch or delete branches, delete files from the shell, or use the web.
- Each job has a spending cap and a turn limit. Costs are charged to the agent that asked and
  show in the funds bar.
- If a work order fails partway, its unfinished changes are stashed
  (`git stash list` shows "simgentic: unfinished …") and the project goes back to your branch.

For Unity projects, Claude Code is told never to touch `Library/`, `Temp/`, `Logs/`,
`UserSettings/` or `.meta` files unless the work order is about them. Unity re-imports changed
files when you switch back to it.
