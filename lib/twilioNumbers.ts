// Simgentic rents phone numbers for its users from one Twilio account (the business's), so a user
// never sees Twilio: they place a telephone, type their cell, and get a number. Twilio bills the
// business; the business bills its customers.
//
// Server env (Vercel):
//   TWILIO_ACCOUNT_SID   the business account (AC...)
//   TWILIO_AUTH_TOKEN    its auth token; also checks webhook signatures (lib/phone.ts)
//   PHONE_MAX_NUMBERS    optional cap on numbers per household (default 3)
//   TWILIO_API_BASE      optional, tests only (default https://api.twilio.com)
//
// Twilio REST API 2010-04-01: AvailablePhoneNumbers (search), IncomingPhoneNumbers (buy, release).

const API = () => (process.env.TWILIO_API_BASE ?? "https://api.twilio.com").replace(/\/+$/, "");
const SID = () => process.env.TWILIO_ACCOUNT_SID ?? "";

export const numbersConfigured = () => /^AC[0-9a-fA-F]{32}$/.test(SID()) && Boolean(process.env.TWILIO_AUTH_TOKEN);
export const maxNumbers = () => Math.max(1, Math.min(50, Number(process.env.PHONE_MAX_NUMBERS) || 3));

async function twilio(method: "GET" | "POST" | "DELETE", path: string, form?: Record<string, string>) {
  const auth = Buffer.from(`${SID()}:${process.env.TWILIO_AUTH_TOKEN ?? ""}`).toString("base64");
  const res = await fetch(`${API()}/2010-04-01/Accounts/${SID()}${path}`, {
    method,
    headers: { authorization: `Basic ${auth}`, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined,
    cache: "no-store",
  });
  if (method === "DELETE" && (res.status === 204 || res.status === 404)) return null;
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Twilio: ${j?.message ?? `HTTP ${res.status}`}`);
  return j;
}

/** A US local number with voice, near the given area code when Twilio has one. */
export async function findNumber(areaCode?: string): Promise<{ phoneNumber: string; place: string } | null> {
  const tries = areaCode ? [`&AreaCode=${areaCode}`, ""] : [""];
  for (const extra of tries) {
    const j = await twilio("GET", `/AvailablePhoneNumbers/US/Local.json?VoiceEnabled=true&PageSize=5${extra}`);
    const n = j?.available_phone_numbers?.[0];
    if (n?.phone_number) return { phoneNumber: n.phone_number, place: [n.locality, n.region].filter(Boolean).join(", ") };
  }
  return null;
}

/** Rent the number and point its calls at Simgentic. */
export async function buyNumber(phoneNumber: string, opts: { voiceUrl: string; statusUrl: string; label: string }) {
  const j = await twilio("POST", "/IncomingPhoneNumbers.json", {
    PhoneNumber: phoneNumber,
    VoiceUrl: opts.voiceUrl,
    VoiceMethod: "POST",
    StatusCallback: opts.statusUrl,
    StatusCallbackMethod: "POST",
    FriendlyName: opts.label.slice(0, 64),
  });
  return { sid: String(j.sid), phoneNumber: String(j.phone_number) };
}

/** Give a number back to Twilio (the telephone was removed). */
export async function releaseNumber(numberSid: string) {
  if (!/^PN[0-9a-fA-F]{32}$/.test(numberSid)) return;
  await twilio("DELETE", `/IncomingPhoneNumbers/${numberSid}.json`);
}
