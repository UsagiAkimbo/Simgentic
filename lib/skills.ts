// Agent skills backed by real data services. Each skill set is a group of tools an agent can call
// (in conversation and in work orders), and the household can use the same tools directly from the
// object that holds them (a filing cabinet's drawers, the easel).
//
//   weather       every agent   US National Weather Service (api.weather.gov): free, public domain,
//                               no key, needs an identifying User-Agent. Places are found with
//                               OpenStreetMap's Nominatim (light use only, one lookup per place, cached).
//   medications   Health Aide   NLM RxNorm (free) for names; openFDA (free key) for labels and recalls
//   occupations   HR            O*NET Web Services v2 (free, registered business, attribution required)
//   art           Art Director  Higgsfield (lib/art.ts), paid per image
//
// Env: OPENFDA_API_KEY (optional, raises openFDA's limits), ONET_API_KEY (needed for occupations),
// WEATHER_CONTACT (an email or site for the weather User-Agent). Every base URL can be overridden
// for tests (NWS_API_BASE, NOMINATIM_BASE, RXNAV_BASE, OPENFDA_BASE, ONET_API_BASE).

import type Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { store } from "./db";
import { artConfigured, artTools, runArtTool } from "./art";

export type SkillSet = "weather" | "medications" | "occupations" | "art";
export type SkillCtx = { member: string; agentId: string };
export type SkillTool = { def: Anthropic.Tool; set: SkillSet; label: string; run: (input: Record<string, unknown>, ctx: SkillCtx) => Promise<string> };

/** Which skill sets each kind of agent has. Agency seats get weather only. */
export function skillsForKind(kind: string | undefined): SkillSet[] {
  const sets: SkillSet[] = ["weather"];
  if (kind === "health-aide") sets.push("medications");
  if (kind === "hr-generalist") sets.push("occupations");
  if (kind === "art-director") sets.push("art");
  return sets;
}

const base = (env: string, dflt: string) => (process.env[env] ?? dflt).replace(/\/+$/, "");
const UA = () => `Simgentic/1.0 (${process.env.WEATHER_CONTACT || "simgentic.vercel.app"})`;
const str = (input: Record<string, unknown>, k: string, max = 200) => (typeof input[k] === "string" ? (input[k] as string).trim().slice(0, max) : "");

async function getJson(url: string, headers: Record<string, string> = {}, timeoutMs = 12000): Promise<unknown> {
  const res = await fetch(url, { headers: { "user-agent": UA(), accept: "application/json", ...headers }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}
type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// ---- Weather --------------------------------------------------------------------------------

export type Place = { place: string; lat: number; lon: number };

/** City, address or ZIP → coordinates (US), cached for good so Nominatim sees each place once. */
export async function geocode(place: string): Promise<Place | null> {
  const q = place.trim().slice(0, 120);
  if (!q) return null;
  const key = `geo/${createHash("sha1").update(q.toLowerCase()).digest("hex").slice(0, 24)}`;
  const hit = await store.get<Place | { none: true }>(key);
  if (hit) return "none" in hit ? null : hit;
  const j = arr(await getJson(`${base("NOMINATIM_BASE", "https://nominatim.openstreetmap.org")}/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`));
  const first = obj(j[0]);
  const lat = Number(first.lat), lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) { await store.put(key, { none: true }); return null; }
  const out = { place: s(first.display_name).split(",").slice(0, 3).join(",").trim() || q, lat, lon };
  await store.put(key, out);
  return out;
}

export type WeatherNow = {
  place: string; tempF: number | null; summary: string; daytime: boolean; icon: string;
  wind: string; alerts: string[]; later: { name: string; text: string }[]; at: string;
};

export function iconFor(summary: string, daytime: boolean): string {
  const t = summary.toLowerCase();
  if (/thunder|storm/.test(t)) return "storm";
  if (/snow|sleet|flurr|ice/.test(t)) return "snow";
  if (/rain|shower|drizzle/.test(t)) return "rain";
  if (/fog|haze|smoke|dust/.test(t)) return "fog";
  if (/wind|breez|gust/.test(t)) return "wind";
  if (/cloud|overcast/.test(t)) return "cloud";
  return daytime ? "sun" : "night";
}

/** Current conditions and the next few forecast periods from the National Weather Service. */
export async function nwsWeather(lat: number, lon: number): Promise<WeatherNow> {
  const B = base("NWS_API_BASE", "https://api.weather.gov");
  const pt = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const points = obj(obj(await getJson(`${B}/points/${pt}`, { accept: "application/geo+json" })).properties);
  if (!points.forecastHourly) throw new Error("The National Weather Service only covers the United States.");
  const rel = obj(obj(points.relativeLocation).properties);
  const place = [s(rel.city), s(rel.state)].filter(Boolean).join(", ");
  const [hourly, daily, alerts] = await Promise.all([
    getJson(s(points.forecastHourly), { accept: "application/geo+json" }),
    points.forecast ? getJson(s(points.forecast), { accept: "application/geo+json" }).catch(() => null) : null,
    getJson(`${B}/alerts/active?point=${pt}`, { accept: "application/geo+json" }).catch(() => null),
  ]);
  const now = obj(arr(obj(obj(hourly).properties).periods)[0]);
  const temp = typeof now.temperature === "number" ? now.temperature : null;
  const tempF = temp === null ? null : s(now.temperatureUnit) === "C" ? Math.round(temp * 9 / 5 + 32) : temp;
  const summary = s(now.shortForecast) || "Unknown";
  const daytime = now.isDaytime !== false;
  return {
    place, tempF, summary, daytime, icon: iconFor(summary, daytime),
    wind: [s(now.windSpeed), s(now.windDirection)].filter(Boolean).join(" "),
    alerts: arr(obj(alerts).features).map((f) => s(obj(obj(f).properties).headline) || s(obj(obj(f).properties).event)).filter(Boolean).slice(0, 3),
    later: arr(obj(obj(daily).properties).periods).slice(0, 3).map((p) => ({ name: s(obj(p).name), text: clip(s(obj(p).detailedForecast) || s(obj(p).shortForecast), 240) })),
    at: new Date().toISOString(),
  };
}

export function weatherText(w: WeatherNow): string {
  return [
    `Weather for ${w.place || "that spot"} (National Weather Service): ${w.tempF ?? "?"}°F, ${w.summary}${w.wind ? `, wind ${w.wind}` : ""}.`,
    ...w.alerts.map((a) => `ALERT: ${a}`),
    ...w.later.map((p) => `${p.name}: ${p.text}`),
  ].join("\n");
}

/** The household's home (set by the owner in Agent life), used when no place is named. */
export const loadHome = () => store.get<Place>("home");

const weatherTool: SkillTool = {
  set: "weather",
  label: "Weather",
  def: {
    name: "get_weather",
    description: "Current weather, alerts and the next day or so of forecast for a US place, from the National Weather Service. Leave 'place' empty for the household's home. US locations only.",
    input_schema: { type: "object", properties: { place: { type: "string", description: "City and state, address or ZIP code; empty for home" } } },
  },
  async run(input) {
    const name = str(input, "place", 120);
    const where = name ? await geocode(name) : await loadHome();
    if (!where) return name ? `Couldn't find "${name}" in the United States.` : "No home location is set yet. Ask for a city or ZIP code (the owner can set home under Agent life).";
    return weatherText(await nwsWeather(where.lat, where.lon));
  },
};

// ---- Medications (RxNorm + openFDA) --------------------------------------------------------

const FDA_NOTE = "From the FDA drug label. Not medical advice: follow the prescriber's and pharmacist's instructions.";
const fdaKey = () => (process.env.OPENFDA_API_KEY ? `api_key=${encodeURIComponent(process.env.OPENFDA_API_KEY)}&` : "");
const drugName = (input: Record<string, unknown>) => str(input, "name", 80).replace(/["\\]/g, "");

const medicationTools: SkillTool[] = [
  {
    set: "medications",
    label: "Medication names",
    def: {
      name: "medication_lookup",
      description: "Look up a medication name (brand or generic, even misspelled) in the National Library of Medicine's RxNorm: the standard name, its active ingredient and brand names.",
      input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    async run(input) {
      const name = drugName(input);
      if (!name) return "Which medication?";
      const B = base("RXNAV_BASE", "https://rxnav.nlm.nih.gov");
      const cand = arr(obj(obj(await getJson(`${B}/REST/approximateTerm.json?maxEntries=4&term=${encodeURIComponent(name)}`)).approximateGroup).candidate);
      const rxcui = s(obj(cand[0]).rxcui);
      if (!rxcui) return `RxNorm has no match for "${name}". Check the spelling on the bottle.`;
      const [props, related] = await Promise.all([
        getJson(`${B}/REST/rxcui/${rxcui}/properties.json`),
        getJson(`${B}/REST/rxcui/${rxcui}/related.json?tty=IN+BN`),
      ]);
      const p = obj(obj(props).properties);
      const groups = arr(obj(obj(related).relatedGroup).conceptGroup);
      const names = (tty: string) => groups.filter((g) => s(obj(g).tty) === tty).flatMap((g) => arr(obj(g).conceptProperties).map((c) => s(obj(c).name))).filter(Boolean);
      return [
        `RxNorm (National Library of Medicine) best match for "${name}": ${s(p.name) || "?"} (RxCUI ${rxcui}).`,
        names("IN").length ? `Active ingredient: ${names("IN").slice(0, 4).join(", ")}.` : "",
        names("BN").length ? `Brand names: ${names("BN").slice(0, 8).join(", ")}.` : "",
      ].filter(Boolean).join("\n");
    },
  },
  {
    set: "medications",
    label: "Drug label",
    def: {
      name: "drug_label",
      description: "The FDA-approved label for a medication (openFDA): what it's for, warnings, when to ask a doctor or stop, and the label's directions. Use exact names; not for diagnosis or dose changes.",
      input_schema: { type: "object", properties: { name: { type: "string", description: "Brand or generic name" } }, required: ["name"] },
    },
    async run(input) {
      const name = drugName(input);
      if (!name) return "Which medication?";
      const q = encodeURIComponent(`openfda.brand_name:"${name}" openfda.generic_name:"${name}"`);
      const j = await getJson(`${base("OPENFDA_BASE", "https://api.fda.gov")}/drug/label.json?${fdaKey()}search=${q}&limit=1`);
      const r = obj(arr(obj(j).results)[0]);
      if (!Object.keys(r).length) return `openFDA has no label for "${name}".`;
      const of = obj(r.openfda);
      const sec = (k: string, n = 700) => clip(arr(r[k]).map(s).join(" ").replace(/\s+/g, " ").trim(), n);
      return [
        `${arr(of.brand_name).map(s)[0] ?? name} (${arr(of.generic_name).map(s)[0] ?? "generic name not listed"}): ${FDA_NOTE}`,
        ...[["Purpose", "purpose"], ["Uses", "indications_and_usage"], ["Warnings", "warnings"], ["Do not use", "do_not_use"], ["Ask a doctor", "ask_doctor"], ["Stop use", "stop_use"], ["Directions", "dosage_and_administration"]]
          .map(([label, k]) => (sec(k) ? `${label}: ${sec(k)}` : "")).filter(Boolean),
      ].join("\n");
    },
  },
  {
    set: "medications",
    label: "Recalls",
    def: {
      name: "drug_recalls",
      description: "Recent FDA recalls (enforcement reports) mentioning a medication, from openFDA.",
      input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    async run(input) {
      const name = drugName(input);
      if (!name) return "Which medication?";
      const q = encodeURIComponent(`product_description:"${name}"`);
      const j = await getJson(`${base("OPENFDA_BASE", "https://api.fda.gov")}/drug/enforcement.json?${fdaKey()}search=${q}&sort=report_date:desc&limit=5`);
      const rows = arr(obj(j).results).map(obj);
      if (!rows.length) return `No FDA recalls found mentioning "${name}".`;
      return [`FDA recalls mentioning "${name}" (openFDA), newest first:`, ...rows.map((r) =>
        `- ${s(r.report_date).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")} · ${s(r.classification)} · ${s(r.status)}: ${clip(s(r.reason_for_recall), 220)} (${clip(s(r.product_description), 120)})`)].join("\n");
    },
  },
];

// ---- Occupations (O*NET) -------------------------------------------------------------------

export const ONET_CREDIT = "Includes information from O*NET Web Services by the U.S. Department of Labor (services.onetcenter.org).";
const onet = async (path: string) => {
  if (!process.env.ONET_API_KEY) throw new Error("The job-roles library isn't switched on yet (ONET_API_KEY).");
  return getJson(`${base("ONET_API_BASE", "https://api-v2.onetcenter.org")}${path}`, { "x-api-key": process.env.ONET_API_KEY });
};
/** Pull readable lines out of an O*NET list response, whatever the list is called. */
const lines = (j: unknown, max: number) => {
  const o = obj(j);
  const list = Object.values(o).find(Array.isArray) as unknown[] | undefined;
  return (list ?? []).map(obj).map((e) => s(e.title) || s(e.name) || s(e.statement) || s(e.description)).filter(Boolean).slice(0, max);
};

const occupationTools: SkillTool[] = [
  {
    set: "occupations",
    label: "Find a job role",
    def: {
      name: "occupation_search",
      description: "Search the U.S. Department of Labor's O*NET database for occupations matching a job title or keywords. Returns O*NET-SOC codes for occupation_details.",
      input_schema: { type: "object", properties: { keyword: { type: "string" } }, required: ["keyword"] },
    },
    async run(input) {
      const kw = str(input, "keyword", 100);
      if (!kw) return "Which job title?";
      const j = obj(await onet(`/online/search?keyword=${encodeURIComponent(kw)}&end=10`));
      const list = (Object.values(j).find(Array.isArray) as unknown[] | undefined ?? []).map(obj);
      if (!list.length) return `O*NET found no occupations for "${kw}".`;
      return [`O*NET occupations for "${kw}":`, ...list.slice(0, 10).map((o) => `- ${s(o.code)} ${s(o.title)}`), ONET_CREDIT].join("\n");
    },
  },
  {
    set: "occupations",
    label: "Job role details",
    def: {
      name: "occupation_details",
      description: "An occupation's description, typical tasks, skills and knowledge from O*NET, for job descriptions, interview guides and onboarding plans. Needs an O*NET-SOC code like 43-6011.00.",
      input_schema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
    },
    async run(input) {
      const code = str(input, "code", 12);
      if (!/^\d{2}-\d{4}\.\d{2}$/.test(code)) return "Use an O*NET-SOC code like 43-6011.00 (find it with occupation_search).";
      const P = `/online/occupations/${code}`;
      const [overview, tasks, skills, knowledge] = await Promise.all([onet(`${P}/`), onet(`${P}/summary/tasks`), onet(`${P}/summary/skills`), onet(`${P}/summary/knowledge`)]);
      if (!overview) return `O*NET has no occupation ${code}.`;
      const o = obj(overview);
      return [
        `${s(o.title) || code} (${code}): ${clip(s(o.description), 600)}`,
        `Tasks:\n${lines(tasks, 10).map((t) => `- ${t}`).join("\n") || "- (none listed)"}`,
        `Skills: ${lines(skills, 10).join(", ") || "(none listed)"}`,
        `Knowledge: ${lines(knowledge, 8).join(", ") || "(none listed)"}`,
        ONET_CREDIT,
      ].join("\n\n");
    },
  },
];

// ---- Registry -------------------------------------------------------------------------------

export function allSkillTools(): SkillTool[] {
  return [weatherTool, ...medicationTools, ...occupationTools, ...(artConfigured() ? artTools() : [])];
}

export function skillToolsFor(sets: SkillSet[]): SkillTool[] {
  return allSkillTools().filter((t) => sets.includes(t.set));
}

/** Run a skill tool by its API name; null when the name isn't a skill (so other tools can try). */
export async function runSkill(name: string, input: Record<string, unknown>, ctx: SkillCtx): Promise<string | null> {
  const art = await runArtTool(name, input, ctx);
  if (art !== null) return art;
  const t = allSkillTools().find((x) => x.def.name === name);
  if (!t) return null;
  try {
    return await t.run(input, ctx);
  } catch (e) {
    return `That lookup failed: ${e instanceof Error ? e.message : "unknown error"}. Say so plainly rather than guessing.`;
  }
}

export const skillGuidance = (sets: SkillSet[]) =>
  [
    sets.includes("weather") ? "You can check the weather (get_weather) for the household's home or any US place." : "",
    sets.includes("medications") ? "You can look up medication names (RxNorm) and FDA labels and recalls (openFDA). Quote them as the label says, never change a dose, and always defer to the prescriber and pharmacist." : "",
    sets.includes("occupations") ? "You can look up real job roles in O*NET (tasks, skills, knowledge) for job descriptions and interview guides; credit O*NET when you use it." : "",
    sets.includes("art") && !artConfigured() ? "Your easel isn't switched on for this site yet, so you can't make images right now: say so, and help plan and write the image descriptions so they're ready." : "",
    sets.includes("art") && artConfigured() ? "You can make images on your easel (make_image) and see what you've made (art_gallery). Each image costs money, so make one at a time unless asked for more." : "",
  ].filter(Boolean).join("\n");
