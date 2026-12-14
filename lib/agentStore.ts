// Per-member, per-agent state for single-function agents (templates/agents.json): the agent's
// memory of your conversations, and for the Secretary, contacts and the call log.
// Stored under members/<member>/<agent> in lib/db.ts (Postgres when deployed, .data/ locally).

import { safeId, store } from "./db";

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

const MAX_HISTORY = 60;
const MAX_CALLS = 200;

const keyFor = (member: string, agent: string) => `members/${safeId(member)}/${safeId(agent)}`;

export async function loadState(member: string, agent: string): Promise<AgentState> {
  const s = await store.get<Partial<AgentState>>(keyFor(member, agent));
  return { history: s?.history ?? [], contacts: s?.contacts ?? [], calls: s?.calls ?? [] };
}

export async function saveState(member: string, agent: string, s: AgentState): Promise<void> {
  s.history = s.history.slice(-MAX_HISTORY);
  s.calls = s.calls.slice(-MAX_CALLS);
  await store.put(keyFor(member, agent), s);
}
