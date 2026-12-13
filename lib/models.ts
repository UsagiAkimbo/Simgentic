// One source of truth for the Claude models Simgentic offers.
//
// The route (app/api/agent/route.ts) and the page (app/page.tsx) both read this file.
// Unity's ModelPanel still shows the older model cards and still emits the older ids
// (unity-bridge/UIOverlayController.cs, ModelIconToId). `uiIds` maps each card to its
// current model, so the existing cards keep working until new card art ships, and
// `uiIdFor` sends the card id back so Unity highlights the right card.

export type ModelId =
  | "claude-haiku-5-5"
  | "claude-sonnet-5-5"
  | "claude-opus-5-5"
  | "claude-fable-5-2";

export type ModelInfo = {
  id: ModelId;
  label: string;
  /** ModelPanel card ids (from UIOverlayController.ModelIconToId) that select this model. */
  uiIds: string[];
};

export const MODELS: ModelInfo[] = [
  { id: "claude-haiku-5-5", label: "Haiku 5.5", uiIds: ["claude-haiku-4-5"] },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", uiIds: ["claude-sonnet-4-5"] },
  // First uiId is the card Unity highlights for this model.
  { id: "claude-opus-5-5", label: "Opus 5.5", uiIds: ["claude-opus-4-6", "claude-3-opus-20240229"] },
  { id: "claude-fable-5-2", label: "Fable 5.2", uiIds: ["claude-opus-4-7"] },
];

export const DEFAULT_MODEL: ModelId = "claude-sonnet-5-5";

/**
 * Resolve any id (a current model id or a legacy ModelPanel card id) to a current model.
 * Unknown ids return null; callers fall back to DEFAULT_MODEL, so a stale Unity build
 * can't break the app.
 */
export function resolveModel(id: unknown): ModelInfo | null {
  if (typeof id !== "string") return null;
  return MODELS.find((m) => m.id === id || m.uiIds.includes(id)) ?? null;
}

export function modelLabel(id: string): string {
  return resolveModel(id)?.label ?? id;
}

/** The ModelPanel card id Unity should highlight for a current model id. */
export function uiIdFor(id: string): string {
  return resolveModel(id)?.uiIds[0] ?? id;
}
