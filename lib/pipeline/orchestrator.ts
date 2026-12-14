// The agent pipeline: Brief → Restate → Premise check → Build → Verify → Approve → Done.
//
// A run advances a task until it needs the owner (confirm the restatement, a fatal premise, an
// approval, work that failed review) or finishes. Each step is saved before the next begins, so a
// run cut off by a serverless time limit resumes from the last saved stage. Quick asks take the
// light path: Brief → Build → Done, with the checks run quietly in between.
//
// Trust ladder (charter.trustRung for new agents; the owner promotes or demotes):
//   1 Shadow       every result waits for the owner to accept it
//   2 Skill+check  two-way work that passes every check finishes alone
//   3 Automated    as rung 2 (scheduled runs come later)
// At every rung, a one-way action (a message, a hand-off) waits for approval.

import Anthropic from "@anthropic-ai/sdk";
import { Charter } from "./charters";
import { judgeFor } from "./judge";
import { Cost, costOf, addCost } from "./pricing";
import { DOORS, PendingAction, runTool, toolDefs, TOOL_LABELS } from "./tools";
import { Stage, Status, Task, TaskEvent, monthKey, saveTask, updateAgent } from "./store";
import { memoryFor } from "@/lib/growth/memory";

export type PipelineEvent =
  | { type: "stage"; taskId: string; agentId: string; stage: Stage; status: Status; note: string; waitingFor?: Task["waitingFor"]; pass?: boolean; quiet?: boolean }
  | { type: "task"; task: Task };
export type Emit = (e: PipelineEvent) => void;

export type Decision =
  | { action: "confirm" }
  | { action: "correct"; text: string }
  | { action: "proceed" }
  | { action: "revise"; text: string }
  | { action: "approve"; ids?: string[] }
  | { action: "reject"; text?: string }
  | { action: "accept" }
  | { action: "retry"; text?: string }
  | { action: "cancel" }
  | { action: "resume" };

const running = new Set<string>(); // task ids with a run in progress in this process
const LIGHT_RETRIES = 1;
const BUILD_TURNS = 8;

const textOf = (m: Anthropic.Message) => m.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim();
function jsonOf<T>(raw: string): Partial<T> {
  try { return JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { return {}; }
}

function persona(c: Charter, owner: string, memory = "") {
  return `${c.rolePrompt}\n\nYour methods:\n${c.methods.map((m) => `- ${m}`).join("\n")}\n\nYou are working for ${owner}.${memory ? `\n\n${memory}` : ""}`;
}

function briefBlock(t: Task) {
  const parts = [`BRIEF:\n${t.brief}`];
  if (t.restatement && t.path === "full") parts.push(`GOAL (confirmed by the owner):\n${t.restatement.goal}\nAssumptions:\n${t.restatement.assumptions.map((a) => `- ${a}`).join("\n")}`);
  if (t.corrections.length) parts.push(`OWNER'S CORRECTIONS:\n${t.corrections.map((c) => `- ${c}`).join("\n")}`);
  return parts.join("\n\n");
}

export class Pipeline {
  private spent: Cost = { inputTokens: 0, outputTokens: 0, searches: 0, usd: 0 };
  /** What the agent has learned (lib/growth): notes, applied lessons, teammate agreements. */
  private memory = "";

  constructor(private task: Task, private charter: Charter, private client: Anthropic, private owner: string, private emit: Emit) {}

  get busy() { return running.has(this.task.id); }

  private charge(model: string, usage: Anthropic.Usage | undefined) {
    const c = costOf(model, usage);
    this.task.cost = addCost(this.task.cost, c);
    this.spent = addCost(this.spent, c);
  }

  private async step(stage: Stage, note: string, extra: Partial<Extract<PipelineEvent, { type: "stage" }>> = {}, ms?: number) {
    const t = this.task;
    const ev: TaskEvent = { at: new Date().toISOString(), stage, note, ...(ms !== undefined ? { ms } : {}) };
    t.events.push(ev);
    if (t.events.length > 80) t.events = t.events.slice(-80);
    await saveTask(t);
    this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage, status: t.status, note, waitingFor: t.waitingFor, ...extra });
  }

  private async timed<T>(stage: Stage, fn: () => Promise<T>): Promise<[T, number]> {
    const start = Date.now();
    const r = await fn();
    const ms = Date.now() - start;
    this.task.stageMs[stage] = (this.task.stageMs[stage] ?? 0) + ms;
    return [r, ms];
  }

  private wait(stage: Stage, waitingFor: NonNullable<Task["waitingFor"]>) {
    this.task.stage = stage;
    this.task.status = "waiting";
    this.task.waitingFor = waitingFor;
  }

  /** Apply the owner's decision, then advance. */
  async decide(d: Decision): Promise<Task> {
    const t = this.task;
    if (d.action === "cancel") {
      t.status = "cancelled"; t.waitingFor = undefined;
      for (const a of t.actions) if (a.state === "pending") a.state = "rejected";
      await this.step(t.stage, "Cancelled by the owner.");
      return this.finish();
    }
    if (d.action === "resume") {
      if (t.status !== "running" && t.status !== "failed") throw new Error("Nothing to resume.");
      t.status = "running"; t.error = undefined;
      return this.run();
    }
    if (t.status !== "waiting") throw new Error("This work order isn't waiting for you.");
    switch (t.waitingFor) {
      case "confirm":
        if (d.action === "confirm") { t.stage = "premise"; }
        else if (d.action === "correct" && d.text.trim()) { t.corrections.push(d.text.trim().slice(0, 2000)); t.stage = "brief"; }
        else throw new Error("Confirm the restatement or send a correction.");
        break;
      case "premise":
        if (d.action === "proceed") { t.corrections.push(`Proceed despite the premise concern: ${t.premise?.issue ?? ""}`); t.stage = "build"; }
        else if (d.action === "revise" && d.text.trim()) { t.brief = `${t.brief}\n\nRevised by the owner: ${d.text.trim().slice(0, 2000)}`; t.premise = undefined; t.stage = "brief"; }
        else throw new Error("Proceed, revise the brief, or cancel.");
        break;
      case "review-failed":
        if (d.action === "accept") { t.corrections.push("The owner accepted the work despite failed checks."); t.stage = "approve"; }
        else if (d.action === "retry") { if (d.text?.trim()) t.corrections.push(d.text.trim().slice(0, 2000)); t.stage = "build"; }
        else throw new Error("Accept the work, send it back, or cancel.");
        break;
      case "approve":
        if (d.action === "approve") {
          const ids = d.ids && d.ids.length ? new Set(d.ids) : null;
          for (const a of t.actions) {
            if (a.state !== "pending") continue;
            if (!ids || ids.has(a.id)) {
              a.state = "approved";
              if (a.tool === "dispatch_work_order" && this.charter.workspace) {
                // The hand-off is real: a job for the runner on the owner's PC.
                const { createJob } = await import("@/lib/runner");
                const job = await createJob({
                  kind: "work", member: t.member, workspaceId: this.charter.workspace.id,
                  title: String(a.input.title ?? "Work order").slice(0, 160), prompt: String(a.input.work_order ?? ""),
                  source: { agentId: t.agentId, taskId: t.id, actionId: a.id },
                });
                a.jobId = job.id;
                a.note = `Sent to Claude Code on your PC (${this.charter.workspace.name}). It works on a new branch; nothing merges until you say so.`;
              } else {
                a.note = "Approved. No live channel is connected yet, so copy it from here and send it yourself.";
              }
            }
            else { a.state = "rejected"; a.note = "Not approved."; }
          }
          t.stage = "done";
        } else if (d.action === "reject") {
          for (const a of t.actions) if (a.state === "pending") { a.state = "rejected"; a.note = d.text?.slice(0, 400) || "Rejected."; }
          t.status = "rejected"; t.waitingFor = undefined;
          await this.step("approve", "Rejected by the owner.");
          return this.finish();
        } else throw new Error("Approve or reject.");
        break;
      default:
        throw new Error("Nothing to decide.");
    }
    t.status = "running"; t.waitingFor = undefined;
    return this.run();
  }

  /** Advance until the task waits for the owner or ends. */
  async run(): Promise<Task> {
    const t = this.task;
    if (running.has(t.id)) throw new Error("This work order is already running.");
    running.add(t.id);
    try {
      this.memory = await memoryFor(t.member, t.agentId).catch(() => "");
      while (t.status === "running") {
        switch (t.stage) {
          case "brief": await this.restate(); break;
          case "restate": t.stage = "premise"; break;
          case "premise": await this.premise(); break;
          case "build": await this.build(); break;
          case "verify": await this.verify(); break;
          case "approve": await this.approve(); break;
          case "done": await this.done(); break;
        }
      }
    } catch (e) {
      t.status = "failed";
      t.error = e instanceof Error ? e.message.slice(0, 500) : "The pipeline stopped.";
      await this.step(t.stage, `Stopped: ${t.error}`);
    } finally {
      running.delete(t.id);
    }
    return this.finish();
  }

  private async finish(): Promise<Task> {
    const t = this.task;
    await saveTask(t);
    const usd = this.spent.usd;
    this.spent = { inputTokens: 0, outputTokens: 0, searches: 0, usd: 0 };
    await updateAgent(t.member, t.agentId, this.charter.trustRung, (r) => {
      r.spendUsd = Math.round((r.spendUsd + usd) * 1e6) / 1e6;
      const k = monthKey();
      r.monthly[k] = Math.round(((r.monthly[k] ?? 0) + usd) * 1e6) / 1e6;
    });
    this.emit({ type: "task", task: t });
    return t;
  }

  // ---- Stages -------------------------------------------------------------------------------

  private async restate() {
    const t = this.task, c = this.charter;
    this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "brief", status: "running", note: "Reading the brief…" });
    const system = `${persona(c, this.owner, this.memory)}\n\n[[stage:restate]] Before doing any work, decide how much process this request needs and restate it.
- "light": a quick question or small lookup that one answer settles.
- "full": real work: a document, a plan, anything with consequences or several parts.
Push past the literal request to the outcome the owner actually needs.
Answer with ONLY JSON: {"path": "light"|"full", "outcome": "<the real outcome in one sentence>", "goal": "<the goal in your own words, 1-3 sentences>", "assumptions": ["<your top 3 assumptions>"]}`;
    const [msg, ms] = await this.timed("brief", () =>
      this.client.messages.create({ model: c.model, max_tokens: 800, system, messages: [{ role: "user", content: briefBlock({ ...t, restatement: undefined }) }] }));
    this.charge(c.model, msg.usage);
    const r = jsonOf<{ path: string; outcome: string; goal: string; assumptions: string[] }>(textOf(msg));
    t.restatement = {
      goal: String(r.goal ?? t.brief).slice(0, 1200),
      outcome: String(r.outcome ?? "").slice(0, 400),
      assumptions: (Array.isArray(r.assumptions) ? r.assumptions : []).slice(0, 3).map((a) => String(a).slice(0, 300)),
    };
    const chosen = c.path === "auto" ? (r.path === "light" && t.corrections.length === 0 ? "light" : "full") : c.path;
    t.path = chosen;
    if (chosen === "light") {
      t.stage = "build";
      await this.step("brief", "Quick ask: straight to work.", {}, ms);
    } else if (t.autoConfirm) {
      // An Agency assignment: the owner already approved the plan it came from.
      t.stage = "premise";
      await this.step("restate", `Restated the goal: ${t.restatement.goal} (confirmed by the meeting plan)`, {}, ms);
    } else {
      this.wait("restate", "confirm");
      await this.step("restate", `Restated the goal: ${t.restatement.goal}`, {}, ms);
    }
  }

  private async premise() {
    const t = this.task, c = this.charter;
    this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "premise", status: "running", note: "Checking the premise…" });
    const system = `${persona(c, this.owner, this.memory)}\n\n[[stage:premise]] Before building anything, attack the premise of this request using your methods. Is it based on a wrong assumption, impossible, unsafe, outside your role, or likely to produce something the owner can't use?
- "ok": sound.
- "concern": a real but non-fatal issue; you'll proceed and mention it.
- "fatal": building it as asked would waste the work or cause harm.
Answer with ONLY JSON: {"verdict": "ok"|"concern"|"fatal", "issue": "<the problem, or empty>", "suggestion": "<how to fix the brief, or empty>"}`;
    const [msg, ms] = await this.timed("premise", () =>
      this.client.messages.create({ model: c.model, max_tokens: 600, system, messages: [{ role: "user", content: briefBlock(t) }] }));
    this.charge(c.model, msg.usage);
    const r = jsonOf<{ verdict: string; issue: string; suggestion: string }>(textOf(msg));
    const verdict = r.verdict === "fatal" || r.verdict === "concern" ? r.verdict : "ok";
    t.premise = { verdict, issue: String(r.issue ?? "").slice(0, 600), suggestion: String(r.suggestion ?? "").slice(0, 600) };
    if (verdict === "fatal") {
      this.wait("premise", "premise");
      await this.step("premise", `Premise problem: ${t.premise.issue}`, {}, ms);
    } else {
      t.stage = "build";
      await this.step("premise", verdict === "concern" ? `Noted a concern: ${t.premise.issue}` : "Premise holds.", {}, ms);
    }
  }

  private async build() {
    const t = this.task, c = this.charter;
    const attempt = t.attempts.length + 1;
    this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "build", status: "running", note: attempt > 1 ? `Reworking (attempt ${attempt})…` : "Working…" });
    const oneWay = c.tools.filter((n) => DOORS[n] === "one-way").map((n) => TOOL_LABELS[n]);
    const system = `${persona(c, this.owner, this.memory)}\n\n[[stage:build]] Do the work now and deliver it complete in your reply: the finished result, not a plan.
${t.premise?.verdict === "concern" ? `Mention this concern where it matters: ${t.premise.issue}\n` : ""}Your work will be graded pass/fail by an independent reviewer on these checks:
${c.checks.map((x, i) => `${i + 1}. ${x}`).join("\n")}
${oneWay.length ? `One-way actions (${oneWay.join(", ")}) are never carried out by you: calling those tools only queues them for the owner's approval. Include the full content of anything you queue in your reply too.\n` : ""}If something essential is missing from the brief, state your assumption and list it under "Open questions" at the end.`;

    const messages: Anthropic.MessageParam[] = [{ role: "user", content: briefBlock(t) }];
    const last = t.attempts.at(-1);
    if (last && !last.pass) {
      messages.push({ role: "assistant", content: last.output || "(no output)" });
      const failed = last.checks.filter((x) => !x.pass).map((x) => `- ${x.check}: ${x.reason}`).join("\n");
      const extra = t.corrections.length ? `\nOwner's notes:\n${t.corrections.slice(-2).map((x) => `- ${x}`).join("\n")}` : "";
      messages.push({ role: "user", content: `The reviewer failed these checks:\n${failed}\n${last.notes ? `Most important fix: ${last.notes}\n` : ""}${extra}\nGive the complete revised work, not just the changes.` });
    }

    // Queue one-way actions from this attempt only (a rework replaces the earlier queue).
    t.actions = t.actions.filter((a) => a.state !== "pending");
    const queued: PendingAction[] = [];
    const tools = toolDefs(c.tools, c.workspace);
    const [output, ms] = await this.timed("build", async () => {
      let final = "";
      for (let turn = 0; turn < BUILD_TURNS; turn++) {
        const msg = await this.client.messages.create({ model: c.model, max_tokens: 8000, system, messages, tools });
        this.charge(c.model, msg.usage);
        const text = textOf(msg);
        if (text) final = text;
        if (msg.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: msg.content }); continue; }
        if (msg.stop_reason !== "tool_use") break;
        messages.push({ role: "assistant", content: msg.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const b of msg.content) {
          if (b.type !== "tool_use") continue;
          if (b.name === "explore_code") this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "build", status: "running", note: "Reading the project's code on your PC…" });
          const out = await runTool(b.name, (b.input ?? {}) as Record<string, unknown>, { member: t.member, agentId: t.agentId, taskId: t.id, queue: (a) => queued.push(a), workspace: c.workspace });
          if (b.name !== "explore_code") this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "build", status: "running", note: b.name === "save_to_files" ? "Filing a document…" : "Queued an action for your approval…" });
          results.push({ type: "tool_result", tool_use_id: b.id, content: out });
        }
        messages.push({ role: "user", content: results });
      }
      return final;
    });
    t.actions.push(...queued);
    t.attempts.push({ output: output.slice(0, 60000), checks: [], pass: false, notes: "", at: new Date().toISOString() });
    t.stage = "verify";
    await this.step("build", `Draft ${attempt} ready${queued.length ? `, ${queued.length} action${queued.length > 1 ? "s" : ""} queued` : ""}.`, {}, ms);
  }

  private async verify() {
    const t = this.task, c = this.charter;
    const quiet = t.path === "light";
    this.emit({ type: "stage", taskId: t.id, agentId: t.agentId, stage: "verify", status: "running", note: "Under review…", quiet });
    const a = t.attempts.at(-1)!;
    const judge = judgeFor(c.judge, this.client);
    const [v, ms] = await this.timed("verify", () =>
      judge.review({ brief: t.brief, goal: t.path === "full" ? t.restatement?.goal : undefined, checks: c.checks, output: a.output, actions: t.actions.filter((x) => x.state === "pending").map((x) => `- ${x.summary}`) }));
    this.task.cost = addCost(this.task.cost, v.cost);
    this.spent = addCost(this.spent, v.cost);
    a.checks = v.checks; a.pass = v.pass; a.notes = v.notes;
    const passed = v.checks.filter((x) => x.pass).length;
    await updateAgent(t.member, t.agentId, c.trustRung, (r) => { r.checksRun += v.checks.length; r.checksPassed += passed; });
    const maxRetries = quiet ? LIGHT_RETRIES : c.maxRetries;
    const note = `${v.pass ? "Passed" : "Failed"} review: ${passed}/${v.checks.length} checks.`;
    if (v.pass) {
      t.stage = "approve";
    } else if (t.attempts.length <= maxRetries) {
      t.stage = "build";
    } else {
      this.wait("verify", "review-failed");
    }
    await this.step("verify", note, { pass: v.pass, quiet }, ms);
  }

  private async approve() {
    const t = this.task;
    const pending = t.actions.filter((a) => a.state === "pending");
    if (pending.length || t.rung <= 1) {
      this.wait("approve", "approve");
      await this.step("approve", pending.length ? `Waiting for your approval: ${pending.map((a) => a.summary).join("; ")}` : "Shadow rung: waiting for you to accept the draft.");
    } else {
      t.stage = "done";
    }
  }

  private async done() {
    const t = this.task;
    t.status = "done"; t.waitingFor = undefined;
    await updateAgent(t.member, t.agentId, this.charter.trustRung, (r) => {
      r.done += 1;
      if (t.attempts[0]?.pass) r.firstTryPasses += 1;
    });
    await this.step("done", `Done. Cost $${t.cost.usd.toFixed(4)}.`);
  }
}
