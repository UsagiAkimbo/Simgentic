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
  /** A real call on the phone line (lib/phone.ts), not a practice call. */
  live?: boolean;
  callSid?: string;
  /** The caller's number as the phone network gave it. */
  from?: string;
  /** SHAKEN/STIR caller ID verification from Twilio (StirVerstat), when the network sent one. */
  verstat?: string;
  /** Put-through to the owner's cell: ringing, then accepted (pressed 1) or missed. */
  putThrough?: "ringing" | "accepted" | "missed";
  /** Turns in a row where the caller said nothing. */
  silence?: number;
  /** What the Secretary was told about this caller (caller ID facts), reused on every turn. */
  situation?: string;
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
