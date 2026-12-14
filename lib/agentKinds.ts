// Single-function agents from templates/agents.json. The charter (system prompt) is server-only.
import template from "@/templates/agents.json";

export type AgentKind = {
  id: string;
  title: string;
  tagline: string;
  color: string;
  skills: string[];
  objects: string[];
  actions: string[];
  charter: string;
};

const KINDS = (template as { agents: AgentKind[] }).agents;

export function agentKind(id: unknown): AgentKind | null {
  return typeof id === "string" ? KINDS.find((k) => k.id === id) ?? null : null;
}

export function allKinds(): AgentKind[] {
  return KINDS;
}

export function publicKind(k: AgentKind) {
  const { charter: _charter, ...rest } = k;
  return rest;
}

export function charterFor(k: AgentKind, ownerName: string): string {
  return k.charter.replaceAll("{owner}", ownerName);
}
