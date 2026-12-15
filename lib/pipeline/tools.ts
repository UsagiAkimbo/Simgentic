// The tool registry. Every tool has a door:
//   two-way  reversible; runs during Build without asking (trust rung 2+ may finish on it alone)
//   one-way  can't be taken back (a message sent, work handed off); never runs during Build.
//            The agent's call is queued as a pending action, and the Approve stage asks the owner.
// One-way tools have no live channel yet (no email, phone or Claude Code connection), so an
// approved action is marked "approved, ready to send" and the owner copies it from the panel.

import type Anthropic from "@anthropic-ai/sdk";
import { safeId, store } from "../db";
import { runSkill, SkillSet, skillToolsFor } from "../skills";

export const TOOL_NAMES = ["web_search", "save_to_files", "send_message", "dispatch_work_order"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export type Door = "two-way" | "one-way";

export const DOORS: Record<ToolName, Door> = {
  web_search: "two-way",
  save_to_files: "two-way",
  send_message: "one-way",
  dispatch_work_order: "one-way",
};

export const TOOL_LABELS: Record<ToolName, string> = {
  web_search: "Search and read the web",
  save_to_files: "Save to the file box",
  send_message: "Send a message",
  dispatch_work_order: "Hand a work order to Claude Code",
};

export type PendingAction = {
  id: string;
  tool: ToolName;
  summary: string;
  input: Record<string, unknown>;
  state: "pending" | "approved" | "rejected";
  note?: string;
};

export type ToolContext = { member: string; agentId: string; taskId: string; queue: (a: PendingAction) => void };

const safe = (s: string) => safeId(s, "file");

/** The agent's file box: members/<member>/files/<agent>/<name> → { name, content, savedAt }. */
export const fileBox = (member: string, agentId: string) => `members/${safe(member)}/files/${safe(agentId)}`;
export type BoxFile = { name: string; content: string; savedAt: string };

/** API tool definitions for the tools this charter may use. */
export function toolDefs(names: ToolName[], skills: SkillSet[] = []): Anthropic.ToolUnion[] {
  const defs: Anthropic.ToolUnion[] = skillToolsFor(skills).map((t) => t.def);
  for (const n of names) {
    switch (n) {
      case "web_search":
        // Basic web search: newer versions run code execution, which linked billing can't bill.
        // and reading the pages it finds (lib/webTools.ts explains the versions and the safety rule).
        defs.push({ type: "web_search_20250305", name: "web_search", max_uses: 4 });
        defs.push({ type: "web_fetch_20250910", name: "web_fetch", max_uses: 4, max_content_tokens: 20000 } as unknown as Anthropic.ToolUnion);
        break;
      case "save_to_files":
        defs.push({
          name: "save_to_files",
          description:
            "Save a finished document to your file box so the owner can find it later. Reversible: saving again under the same name keeps the earlier version.",
          input_schema: {
            type: "object",
            properties: {
              name: { type: "string", description: "Short file name, e.g. 'interview-guide'" },
              content: { type: "string", description: "The document, in Markdown" },
            },
            required: ["name", "content"],
          },
        });
        break;
      case "send_message":
        defs.push({
          name: "send_message",
          description:
            "Ask to send a message (email, text or phone call) to someone. This is a one-way action: it is NOT sent now. It waits for the owner's approval after review, so finish your work as if it will be approved.",
          input_schema: {
            type: "object",
            properties: {
              channel: { type: "string", enum: ["email", "text", "call"] },
              to: { type: "string", description: "Who it goes to" },
              subject: { type: "string" },
              body: { type: "string", description: "The full message" },
            },
            required: ["channel", "to", "body"],
          },
        });
        break;
      case "dispatch_work_order":
        defs.push({
          name: "dispatch_work_order",
          description:
            "Ask to hand the finished work order to a Claude Code session. One-way: it is NOT dispatched now; the owner approves it after review.",
          input_schema: {
            type: "object",
            properties: {
              title: { type: "string" },
              work_order: { type: "string", description: "The complete work order, ready to paste into Claude Code" },
            },
            required: ["title", "work_order"],
          },
        });
        break;
    }
  }
  return defs;
}

/** Run a client tool call during Build. One-way tools are queued, never executed here. */
export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const str = (k: string, max = 20000) => (typeof input[k] === "string" ? (input[k] as string).slice(0, max) : "");
  switch (name) {
    case "save_to_files": {
      const box = fileBox(ctx.member, ctx.agentId);
      const base = safe(str("name", 60).replace(/\.md$/i, ""));
      const earlier = await store.get<BoxFile>(`${box}/${base}.md`);
      if (earlier) await store.put(`${box}/${base}.${Date.now()}.md`, earlier); // keep the earlier version
      await store.put(`${box}/${base}.md`, { name: `${base}.md`, content: str("content", 100000), savedAt: new Date().toISOString() });
      return `Saved "${base}.md" to your file box.`;
    }
    case "send_message":
    case "dispatch_work_order": {
      const id = `${ctx.taskId}-a${Date.now().toString(36)}`;
      const summary =
        name === "send_message"
          ? `${str("channel", 10) || "message"} to ${str("to", 120) || "someone"}${str("subject", 120) ? `: ${str("subject", 120)}` : ""}`
          : `Work order: ${str("title", 120) || "untitled"}`;
      ctx.queue({ id, tool: name, summary, input, state: "pending" });
      return "Queued for the owner's approval. It will not be sent unless they approve it after review.";
    }
    default:
      return (await runSkill(name, input, { member: ctx.member, agentId: ctx.agentId })) ?? `Unknown tool ${name}.`;
  }
}
