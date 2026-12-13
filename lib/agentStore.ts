// Per-member, per-agent state for single-function agents (templates/agents.json): the agent's
// memory of your conversations, and for the Secretary, contacts and the call log.
// Stored in .data/members/<member>/<agent>.json (gitignored). See lib/household.ts on deployment.

import { promises as fs } from "node:fs";
import path from "node:path";

export type Turn = { role: "user" | "assistant"; content: string };
export type Contact = { name: string; phone?: string; relation?: string };
export type CallTurn = { from: "caller" | "secretary"; text: string };
export type CallLog = {
  id: string;
  startedAt: string;
  endedAt?: string;
  callerId?: string;
  callerName?: string;
  callbackNumber?: string;
  category?: string;
  action?: string;
  summary?: string;
  transcript: CallTurn[];
};
export type AgentState = { history: Turn[]; contacts: Contact[]; calls: CallLog[] };

const ROOT = path.join(process.cwd(), ".data", "members");
const MAX_HISTORY = 60;
const MAX_CALLS = 200;

const fileFor = (member: string, agent: string) => path.join(ROOT, member, `${agent}.json`);

export async function loadState(member: string, agent: string): Promise<AgentState> {
  try {
    const s = JSON.parse(await fs.readFile(fileFor(member, agent), "utf8"));
    return { history: s.history ?? [], contacts: s.contacts ?? [], calls: s.calls ?? [] };
  } catch {
    return { history: [], contacts: [], calls: [] };
  }
}

export async function saveState(member: string, agent: string, s: AgentState): Promise<void> {
  s.history = s.history.slice(-MAX_HISTORY);
  s.calls = s.calls.slice(-MAX_CALLS);
  const f = fileFor(member, agent);
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, JSON.stringify(s, null, 2));
}
