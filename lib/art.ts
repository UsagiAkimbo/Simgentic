// The Art Director's easel: images (and, when configured, video) made through Simgentic's own
// Higgsfield API account. Users never see Higgsfield; every generation is a charge against the
// household's monthly budget (lib/usage.ts, activity "art"), priced from Higgsfield's published
// per-generation rates.
//
// Higgsfield API (docs.higgsfield.ai): POST https://api.higgsfield.ai/<model path> with
// `Authorization: Key <id>:<secret>` and an Idempotency-Key → { request_id, status, status_url };
// GET status_url until completed (outputs in images[].url, or video.url) or failed / nsfw / canceled.
//
// Env: HF_API_KEY_ID, HF_API_KEY_SECRET (both needed; until then the easel says it's not switched
// on). Optional HF_IMAGE_MODEL (default higgsfield-ai/soul/v2/standard) and HF_IMAGE_USD
// (default 0.0032); HF_VIDEO_MODEL + HF_VIDEO_USD switch on video. HIGGSFIELD_API_BASE for tests.
//
// Stored per member: members/<member>/art/<id>  (Generation)

import type Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";
import { safeId, store } from "./db";
import { recordSpend, spendBlock } from "./usage";
import type { SkillCtx, SkillTool } from "./skills";

export type Generation = {
  id: string;
  agentId: string;
  kind: "image" | "video";
  prompt: string;
  model: string;
  status: "queued" | "in_progress" | "completed" | "failed" | "nsfw" | "canceled";
  requestId: string;
  statusUrl: string;
  urls: string[];
  usd: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

const API = () => (process.env.HIGGSFIELD_API_BASE ?? "https://api.higgsfield.ai").replace(/\/+$/, "");
export const artConfigured = () => Boolean(process.env.HF_API_KEY_ID && process.env.HF_API_KEY_SECRET);
const auth = () => `Key ${process.env.HF_API_KEY_ID}:${process.env.HF_API_KEY_SECRET}`;
const TERMINAL = new Set(["completed", "failed", "nsfw", "canceled"]);

export function artModels() {
  const image = { kind: "image" as const, path: process.env.HF_IMAGE_MODEL || "higgsfield-ai/soul/v2/standard", usd: Number(process.env.HF_IMAGE_USD) || 0.0032 };
  const video = process.env.HF_VIDEO_MODEL ? { kind: "video" as const, path: process.env.HF_VIDEO_MODEL, usd: Number(process.env.HF_VIDEO_USD) || 0.5 } : null;
  return { image, video };
}

const key = (member: string, id: string) => `members/${safeId(member)}/art/${safeId(id)}`;

/** Start one generation. Checks the budget first; charges at submission (Higgsfield bills the request). */
export async function createGeneration(member: string, agentId: string, agentName: string, prompt: string, kind: "image" | "video" = "image"): Promise<Generation> {
  if (!artConfigured()) throw new Error("The easel isn't switched on for this site yet.");
  const p = prompt.trim().slice(0, 1500);
  if (!p) throw new Error("Describe what to make.");
  const m = kind === "video" ? artModels().video : artModels().image;
  if (!m) throw new Error("Video isn't switched on for this site yet.");
  const blocked = await spendBlock();
  if (blocked) throw new Error(blocked);

  const id = crypto.randomUUID();
  const res = await fetch(`${API()}/${m.path}`, {
    method: "POST",
    headers: { authorization: auth(), "content-type": "application/json", "idempotency-key": id },
    body: JSON.stringify({ prompt: p }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Higgsfield: ${j?.detail ?? j?.message ?? `HTTP ${res.status}`}`);
  const now = new Date().toISOString();
  const g: Generation = {
    id, agentId, kind, prompt: p, model: m.path, status: (j.status as Generation["status"]) ?? "queued",
    requestId: String(j.request_id ?? ""), statusUrl: String(j.status_url ?? `${API()}/requests/${j.request_id}/status`),
    urls: [], usd: m.usd, createdAt: now, updatedAt: now,
  };
  await store.put(key(member, id), g);
  await recordSpend(member, { agentId, agentName, activity: "art", cost: { inputTokens: 0, outputTokens: 0, searches: 0, usd: m.usd } });
  return g;
}

/** Ask Higgsfield how a pending generation is doing (only its own API host is ever called). */
export async function refreshGeneration(member: string, g: Generation): Promise<Generation> {
  if (TERMINAL.has(g.status)) return g;
  let url: URL;
  try { url = new URL(g.statusUrl); } catch { return g; }
  if (url.origin !== new URL(API()).origin) return g;
  const res = await fetch(url, { headers: { authorization: auth() }, signal: AbortSignal.timeout(10000), cache: "no-store" });
  if (!res.ok) return g;
  const j = await res.json().catch(() => ({}));
  const urls = [
    ...(Array.isArray(j.images) ? j.images.map((i: { url?: string }) => i?.url) : []),
    j.video?.url, ...(Array.isArray(j.videos) ? j.videos.map((v: { url?: string }) => v?.url) : []),
  ].filter((u): u is string => typeof u === "string" && /^https:\/\//.test(u));
  const next: Generation = { ...g, status: (j.status as Generation["status"]) ?? g.status, urls: urls.length ? urls : g.urls, updatedAt: new Date().toISOString() };
  if (next.status === "failed") next.error = String(j.error ?? j.detail ?? "Higgsfield couldn't make it.");
  if (next.status === "nsfw") next.error = "Higgsfield's safety filter refused it.";
  await store.put(key(member, g.id), next);
  return next;
}

export async function listGenerations(member: string, refresh = true): Promise<Generation[]> {
  const all = (await store.list<Generation>(`members/${safeId(member)}/art/`)).map((e) => e.value);
  all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const recent = all.slice(0, 24);
  if (!refresh || !artConfigured()) return recent;
  return Promise.all(recent.map((g) => (TERMINAL.has(g.status) ? g : refreshGeneration(member, g).catch(() => g))));
}

// ---- As agent tools ---------------------------------------------------------------------------

export function artTools(): SkillTool[] {
  const tools: SkillTool[] = [
    {
      set: "art", label: "Make an image",
      def: {
        name: "make_image",
        description: "Make one image on your easel from a detailed visual description (subject, setting, style, lighting, framing). It takes about a minute and appears in the easel's gallery; it costs money, so make one at a time unless asked.",
        input_schema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
      },
      run: async () => "", // handled by runArtTool (needs the agent's name)
    },
    {
      set: "art", label: "Gallery",
      def: {
        name: "art_gallery",
        description: "List the images (and videos) on your easel, newest first, with their status and links.",
        input_schema: { type: "object", properties: {} },
      },
      run: async () => "",
    },
  ];
  if (artModels().video) tools.splice(1, 0, {
    set: "art", label: "Make a video",
    def: {
      name: "make_video",
      description: "Make a short video clip from a description. Slower and much more expensive than an image; only when asked for video.",
      input_schema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
    },
    run: async () => "",
  });
  return tools;
}

export async function runArtTool(name: string, input: Record<string, unknown>, ctx: SkillCtx): Promise<string | null> {
  if (name !== "make_image" && name !== "make_video" && name !== "art_gallery") return null;
  try {
    if (name === "art_gallery") {
      const gs = await listGenerations(ctx.member);
      if (!gs.length) return "The easel is empty.";
      return gs.slice(0, 10).map((g) => `- ${g.kind} "${g.prompt.slice(0, 80)}": ${g.status}${g.urls[0] ? ` ${g.urls[0]}` : ""}`).join("\n");
    }
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    const g = await createGeneration(ctx.member, ctx.agentId, "Art Director", prompt, name === "make_video" ? "video" : "image");
    return `Started (${g.kind}, about $${g.usd.toFixed(g.usd < 0.01 ? 4 : 2)}). It will appear on the easel in the gallery when it's ready; tell the owner to tap the easel to see it.`;
  } catch (e) {
    return `Couldn't start it: ${e instanceof Error ? e.message : "unknown error"}`;
  }
}

export type ArtToolDef = Anthropic.Tool;
