// The Secretary's side of a phone call, one caller turn at a time. Shared by practice calls
// (app/api/agents/[kind], typed or spoken in the browser) and real calls on the phone line
// (app/api/phone, through Twilio), so both behave exactly the same.

import type Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL } from "./models";
import { AgentKind, charterFor } from "./agentKinds";
import { CallLog, Contact } from "./agentStore";
import { costOf } from "./pipeline/pricing";
import { recordSpend } from "./usage";

export const CALL_ACTIONS = new Set(["continue", "put-through", "take-message", "do-not-call", "end"]);
export type CallAction = "continue" | "put-through" | "take-message" | "do-not-call" | "end";
export const MAX_TURNS = 40;

export function contactsBlock(contacts: Contact[]): string {
  if (!contacts.length) return "Contact list: (empty: nobody is on the ring-through list yet).";
  return "Contact list (ring straight through):\n" + contacts.map((c) => `- ${c.name}${c.relation ? ` (${c.relation})` : ""}${c.phone ? `, ${c.phone}` : ""}`).join("\n");
}

/** The last 10 digits of a phone number, for matching "+1 (555) 010-2222" with "5550102222". */
export const digits10 = (n: string | undefined) => (n ?? "").replace(/\D/g, "").slice(-10);

export function matchContact(contacts: Contact[], number: string | undefined): Contact | null {
  const d = digits10(number);
  if (d.length < 7) return null;
  return contacts.find((c) => digits10(c.phone) === d) ?? null;
}

/** What the phone network says about the caller ID, in words the Secretary can weigh. */
export function verstatNote(v: string | undefined): string {
  if (!v) return "The network sent no caller ID verification (common for older carriers; not proof of anything).";
  if (/Passed-A/.test(v)) return "The network fully verified this caller ID (attestation A): the number is very likely genuine.";
  if (/Passed-B/.test(v)) return "The network partly verified this caller ID (attestation B): the call is from a known provider, but the number itself isn't confirmed.";
  if (/Passed-C/.test(v)) return "The network barely verified this caller ID (attestation C): treat the number as unconfirmed.";
  if (/Failed/.test(v)) return "Caller ID verification FAILED: the number may be spoofed. Be extra careful; scammers fake numbers.";
  return "The network could not verify this caller ID.";
}

export type TurnResult = {
  reply: string;
  action: CallAction;
  category: string;
  callerName: string;
  summary: string;
  ended: boolean;
};

const textOf = (msg: Anthropic.Message) => msg.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();

/**
 * One Secretary turn: adds what the caller said (if anything) and her reply to the call's
 * transcript, and records what it cost. The caller saves the agent state afterwards.
 * `situation` is extra context for this call (practice note, or caller ID facts on a real call).
 */
export async function secretaryTurn(opts: {
  anthropic: Anthropic;
  member: { id: string; name: string };
  kind: AgentKind;
  contacts: Contact[];
  call: CallLog;
  said: string;
  situation: string;
}): Promise<TurnResult> {
  const { anthropic, member, kind, contacts, call, said, situation } = opts;
  if (said) call.transcript.push({ from: "caller", text: said });

  // The call so far as a conversation: caller lines are user turns, the Secretary's are assistant turns.
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `[Incoming call. Caller ID: ${call.callerId}. The line just connected; answer it.]` }];
  for (const t of call.transcript) {
    if (t.from === "secretary") messages.push({ role: "assistant", content: t.text });
    else if (messages[messages.length - 1].role === "user") messages[messages.length - 1] = { role: "user", content: `${messages[messages.length - 1].content}\n${t.text}` };
    else messages.push({ role: "user", content: t.text });
  }
  if (messages[messages.length - 1].role === "assistant") throw new Error("Waiting for the caller to speak.");

  const system = `${charterFor(kind, member.name)}\n\n${contactsBlock(contacts)}\n\n${situation}`;
  let msg: Anthropic.Message;
  try {
    msg = await anthropic.messages.create({ model: DEFAULT_MODEL, max_tokens: 800, system, messages });
  } catch (e) {
    if (said) call.transcript.pop();
    throw e;
  }
  await recordSpend(member.id, { agentId: `kind:${kind.id}`, agentName: kind.title, activity: "call", cost: costOf(DEFAULT_MODEL, msg.usage) });

  const raw = textOf(msg);
  let r: Record<string, string> = {};
  const m = raw.match(/\{[\s\S]*\}/);
  try { r = m ? JSON.parse(m[0]) : {}; } catch { r = {}; }
  const reply = (r.reply || raw.replace(/\{[\s\S]*\}/, "").trim() || "Sorry, could you say that again?").slice(0, 1200);
  const action = (CALL_ACTIONS.has(r.action) ? r.action : "continue") as CallAction;
  call.transcript.push({ from: "secretary", text: reply });
  if (r.callerName) call.callerName = String(r.callerName).slice(0, 80);
  if (r.callbackNumber) call.callbackNumber = String(r.callbackNumber).slice(0, 32);
  if (r.category) call.category = String(r.category).slice(0, 20);
  if (r.summary) call.summary = String(r.summary).slice(0, 400);
  call.action = action;
  const ended = action !== "continue" && action !== "put-through" ? true : call.transcript.length >= MAX_TURNS;
  if (ended) call.endedAt = new Date().toISOString();
  return { reply, action, category: call.category ?? "unknown", callerName: call.callerName ?? "", summary: call.summary ?? "", ended };
}
