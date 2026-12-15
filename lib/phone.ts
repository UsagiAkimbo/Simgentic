// The Secretary's phone line, through Twilio. The owner forwards their cell to a Twilio number;
// Twilio calls app/api/phone for every call and every turn of it, and the Secretary answers with
// TwiML (Twilio's call instructions): speech in, speech out, one turn at a time.
//
// Stored in lib/db.ts:
//   members/<member>/phone   PhoneLine: the Twilio number, the owner's cell, voice, ring time
//   phone-numbers            { "<10-digit Twilio number>": member }   which member a call is for
//   phone-calls/<CallSid>    { member, callId }                          a live call → its CallLog
//
// Server env: TWILIO_AUTH_TOKEN (checks that requests really come from Twilio). Optional
// PHONE_BASE_URL (e.g. https://simgentic.vercel.app) if the public address differs from the
// request's host.

import twilio from "twilio";
import { safeId, store } from "./db";
import { digits10 } from "./secretary";

export type PhoneLine = {
  /** The Twilio number the cell forwards to, E.164 (+15551234567). */
  number: string;
  /** Where put-through calls ring: the owner's own cell, E.164. */
  cell: string;
  voice: string;
  /** Seconds to ring the cell before taking a message. */
  ringSeconds: number;
  updatedAt: string;
};

export const VOICES = [
  { id: "Polly.Joanna-Generative", label: "Joanna (warm, natural)" },
  { id: "Polly.Ruth-Neural", label: "Ruth (clear)" },
  { id: "Polly.Stephen-Neural", label: "Stephen (male)" },
] as const;
const DEFAULT_VOICE = VOICES[0].id;

const lineKey = (member: string) => `members/${safeId(member)}/phone`;

/** "+1 (555) 010-2222", "555-010-2222" → "+15550102222". US/Canada numbers only for now. */
export function toE164(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const d = raw.replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return null;
}

export async function loadLine(member: string): Promise<PhoneLine | null> {
  return store.get<PhoneLine>(lineKey(member));
}

export async function saveLine(member: string, change: { number?: unknown; cell?: unknown; voice?: unknown; ringSeconds?: unknown }): Promise<PhoneLine> {
  const cur = await loadLine(member);
  const number = change.number !== undefined ? toE164(change.number) : cur?.number ?? null;
  const cell = change.cell !== undefined ? toE164(change.cell) : cur?.cell ?? null;
  if (!number) throw new Error("Enter the Twilio number as a US phone number, like +1 555 010 2222.");
  if (!cell) throw new Error("Enter your cell number, where family calls should ring.");
  if (digits10(number) === digits10(cell)) throw new Error("The Twilio number and your cell must be different numbers.");
  const voice = typeof change.voice === "string" && VOICES.some((v) => v.id === change.voice) ? change.voice : cur?.voice ?? DEFAULT_VOICE;
  const ring = Number(change.ringSeconds ?? cur?.ringSeconds ?? 18);
  const ringSeconds = Math.round(Math.min(40, Math.max(8, Number.isFinite(ring) ? ring : 18)));

  // One member per Twilio number.
  const index = (await store.get<Record<string, string>>("phone-numbers")) ?? {};
  const owner = index[digits10(number)];
  if (owner && owner !== member) throw new Error("That Twilio number is already set up for someone else in the household.");
  if (cur && digits10(cur.number) !== digits10(number)) delete index[digits10(cur.number)];
  index[digits10(number)] = member;
  await store.put("phone-numbers", index);

  const line: PhoneLine = { number, cell, voice, ringSeconds, updatedAt: new Date().toISOString() };
  await store.put(lineKey(member), line);
  return line;
}

/** Take the line down (the telephone was removed). */
export async function removeLine(member: string) {
  const cur = await loadLine(member);
  if (!cur) return;
  const index = (await store.get<Record<string, string>>("phone-numbers")) ?? {};
  if (index[digits10(cur.number)] === member) { delete index[digits10(cur.number)]; await store.put("phone-numbers", index); }
  await store.del(lineKey(member));
}

export async function memberForNumber(to: string | undefined): Promise<string | null> {
  const d = digits10(to);
  if (!d) return null;
  return ((await store.get<Record<string, string>>("phone-numbers")) ?? {})[d] ?? null;
}

const callKey = (sid: string) => `phone-calls/${safeId(sid)}`;
export const rememberCall = (sid: string, member: string, callId: string) => store.put(callKey(sid), { member, callId, at: new Date().toISOString() });
export const findCall = (sid: string) => store.get<{ member: string; callId: string }>(callKey(sid));

// ---- Requests from Twilio ---------------------------------------------------------------------

export const authTokenSet = () => Boolean(process.env.TWILIO_AUTH_TOKEN);

/** The public origin Twilio called, e.g. https://simgentic.vercel.app. */
export function publicBase(headers: Headers, fallback: string): string {
  if (process.env.PHONE_BASE_URL) return process.env.PHONE_BASE_URL.replace(/\/+$/, "");
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  const proto = headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : fallback;
}

/**
 * Check X-Twilio-Signature with Twilio's own validator (their docs advise against hand-rolled
 * checks). `url` must be exactly the URL Twilio requested, query string included.
 */
export function fromTwilio(signature: string | null, url: string, params: Record<string, string>): boolean {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !signature) return false;
  return twilio.validateRequest(token, signature, url, params);
}

// ---- TwiML ----------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
export const say = (text: string, voice: string) => `<Say voice="${esc(voice)}">${esc(text)}</Say>`;
export const twiml = (inner: string) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { "content-type": "text/xml; charset=utf-8" } });

/** Say something, then listen for the caller's answer (posted to `action`, even if silent). */
export const sayAndListen = (text: string, voice: string, action: string) =>
  `<Gather input="speech" language="en-US" speechTimeout="auto" actionOnEmptyResult="true" action="${esc(action)}" method="POST">${say(text, voice)}</Gather>`;

/** Ring the owner's cell. They hear who it is and press 1 to take it (`screen` URL). */
export const ringCell = (line: PhoneLine, action: string, screen: string) =>
  `<Dial callerId="${esc(line.number)}" timeout="${line.ringSeconds}" action="${esc(action)}" method="POST"><Number url="${esc(screen)}" method="POST">${esc(line.cell)}</Number></Dial>`;

export const gatherDigit = (text: string, voice: string, action: string) =>
  `<Gather input="dtmf" numDigits="1" timeout="8" action="${esc(action)}" method="POST">${say(text, voice)}</Gather><Hangup/>`;
