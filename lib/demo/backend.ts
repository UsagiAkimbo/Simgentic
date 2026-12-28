// The public demo's backend, running entirely in the visitor's browser. It answers the same /api
// calls the real panels make, from the script in ./content.ts, and keeps everything in memory:
// reloading the page starts over. No /api request ever leaves the page, so the demo can't use
// Claude, Twilio, Higgsfield or the database. (The server agrees: /api needs the site password.)

import agents from "@/templates/agents.json";
import secretaryRoom from "@/templates/rooms/secretary.json";
import hrRoom from "@/templates/rooms/hr-generalist.json";
import artRoom from "@/templates/rooms/art-director.json";
import { CALLS, CALL_HELLO, CallScript, DEMO_AGENTS, DemoAgent, HIRED_AT_START, JOBS, Job, PICTURES, TALK, TALK_FALLBACK, VISITS } from "./content";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;
type Send = (e: Json) => void;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const uid = () => Math.random().toString(36).slice(2, 10);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const kindOf = (agentId: string) => agentId.replace(/^kind:/, "") as DemoAgent;
const isAgent = (k: string): k is DemoAgent => (DEMO_AGENTS as string[]).includes(k);

const GUEST = { id: "guest", name: "Guest", role: "owner", hasPin: false };
const KINDS = DEMO_AGENTS.map((id) => {
  const { charter: _charter, ...k } = (agents as any).agents.find((a: Json) => a.id === id);
  void _charter;
  return k as Json;
});
const titleOf = (k: string) => KINDS.find((x) => x.id === k)?.title ?? k;

// One kit save holding every demo agent's room (what lib/rooms.ts does on the server).
function openingRooms() {
  const save: Json = { OfficeDatas: [], RoomDatas: [], FurnitureManagerData: { OfficeFurnitureEntities: [] } };
  const defaults: { roomId: string; kind: string }[] = [];
  const rooms: [DemoAgent, Json][] = [["secretary", secretaryRoom], ["hr-generalist", hrRoom], ["art-director", artRoom]];
  for (const [kind, raw] of rooms) {
    // The kit's light wood style (room type 2): the default working room has a near-black carpet.
    const tpl: Json = JSON.parse(JSON.stringify(raw).replaceAll('"RoomType":0', '"RoomType":2'));
    const room = tpl.RoomDatas[0];
    save.RoomDatas.push(room);
    defaults.push({ roomId: room.RoomID, kind });
    for (const office of tpl.OfficeDatas) {
      const mine = office.Rooms.filter((r: Json) => r.RoomID === room.RoomID);
      if (!mine.length) continue;
      let target = save.OfficeDatas.find((o: Json) => o.OfficeType === office.OfficeType);
      if (!target) { target = { ...office, Rooms: [] }; save.OfficeDatas.push(target); }
      target.Rooms.push(...mine);
    }
  }
  return { save: JSON.stringify(save), defaults };
}

function createState() {
  const { save, defaults } = openingRooms();
  const perAgent = <T,>(f: (k: DemoAgent) => T) => Object.fromEntries(DEMO_AGENTS.map((k) => [k, f(k)])) as Record<DemoAgent, T>;
  return {
    save, defaults,
    occupants: defaults.filter((d) => HIRED_AT_START.includes(d.kind as DemoAgent)),
    placed: [] as Json[],
    tasks: [] as Json[],
    jobOf: {} as Record<string, Job>,
    files: perAgent(() => [] as Json[]),
    gallery: PICTURES.map((p, i) => ({ id: `p${i}`, kind: "image", prompt: p.prompt, status: "completed", urls: [p.url], usd: 0, createdAt: now() })) as Json[],
    history: perAgent(() => [] as Json[]),
    contacts: [{ name: "Your sister", relation: "Family", phone: "555-0117" }] as Json[],
    calls: [] as Json[],
    callScript: {} as Record<string, { script: CallScript | null; turn: number }>,
    records: perAgent(() => ({ rung: 2, tasks: 0, done: 0, firstTryPasses: 0, checksRun: 0, checksPassed: 0, spendUsd: 0 })),
    needs: perAgent((k) => ({ energy: 0.8, memory: k === "secretary" ? 0.45 : 0.7, practice: k === "hr-generalist" ? 0.4 : 0.75, teamwork: 0.6 })),
    log: perAgent(() => [] as Json[]),
    budgetUsd: 20, stopAtBudget: true, capUsd: 1,
    spend: [] as { agent: string; activity: string; usd: number; at: string }[],
  };
}

const LABELS = { chat: "Talking with agents", call: "Practice calls", work: "Work orders", growth: "Agent life" };
const TOOLS = [{ name: "save_to_files", label: "Save to files", door: "two-way" }, { name: "send_message", label: "Send a message", door: "one-way" }];

export function installDemoBackend(): () => void {
  const real = window.fetch;
  const s = createState();
  const hired = () => [...new Set(s.occupants.map((o) => o.kind))];
  const spend = (agent: string, activity: string, usd: number) => { s.spend.push({ agent, activity, usd, at: now() }); };
  const spent = () => s.spend.reduce((n, e) => n + e.usd, 0);
  const funds = () => ({
    month: now().slice(0, 7), spentUsd: spent(), budgetUsd: s.budgetUsd, leftUsd: Math.max(0, s.budgetUsd - spent()),
    stopAtBudget: s.stopAtBudget, creditsLeftUsd: null, creditsSetAt: null, creditsBalanceUsd: null,
  });
  const roomsPayload = () => ({
    member: GUEST.id, save: s.save, occupants: JSON.stringify({ rooms: s.occupants }), defaults: JSON.stringify({ rooms: s.defaults }),
    kinds: KINDS.map((k) => ({ ...k, hired: hired().includes(k.id), hasRoom: true })),
  });

  // ---- Work orders: the same seven stages as lib/pipeline, on a timer --------------------------
  function sse(work: (send: Send) => Promise<void>) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(c) {
        const send: Send = (e) => { try { c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { /* panel closed: keep going */ } };
        await work(send);
        try { c.close(); } catch { /* closed */ }
      },
    }), { headers: { "content-type": "text/event-stream" } });
  }
  async function stage(t: Json, send: Send, name: string, note: string, ms: number, extra: Json = {}) {
    t.stage = name; t.status = extra.status ?? "running"; t.waitingFor = extra.waitingFor;
    t.stageMs[name] = (t.stageMs[name] ?? 0) + ms;
    t.events.push({ at: now(), stage: name, note, ms });
    send({ type: "stage", taskId: t.id, agentId: t.agentId, stage: name, status: t.status, note, waitingFor: extra.waitingFor, pass: extra.pass });
    await wait(ms);
  }
  const attempt = (t: Json, output: string, checks: Json[], notes = "") => {
    const pass = checks.every((c) => c.pass);
    t.attempts.push({ output, checks, pass, notes, at: now() });
    const r = s.records[kindOf(t.agentId)];
    r.checksRun += checks.length; r.checksPassed += checks.filter((c) => c.pass).length;
    return pass;
  };
  async function build(t: Json, job: Job, send: Send) {
    const passed = job.checks.map((check) => ({ check, pass: true, reason: "" }));
    if (job.path === "full") await stage(t, send, "premise", "Checking the premise… looks sound.", 1800);
    if (job.badDraft) {
      const bad = job.badDraft;
      await stage(t, send, "build", "Writing the first draft…", 3200);
      await stage(t, send, "verify", "Under review…", 2400);
      attempt(t, bad.output, passed.map((c) => (c.check === bad.failed.check ? bad.failed : c)), bad.notes);
      send({ type: "task", task: structuredClone(t) });
      await stage(t, send, "verify", `Failed review: ${bad.failed.reason}`, 3800, { pass: false });
    }
    await stage(t, send, "build", job.badDraft ? "Fixing what the reviewer found…" : "Working…", 3200);
    await stage(t, send, "verify", "Under review…", 2200);
    attempt(t, job.output, passed);
    await stage(t, send, "verify", `Passed review: ${passed.length}/${passed.length} checks.`, 1400, { pass: true });
    if (job.action) t.actions = [{ id: uid(), tool: "send_message", summary: job.action.summary, input: { body: job.action.body }, state: "pending" }];
    if (job.action || t.rung === 1) {
      await stage(t, send, "approve", job.action ? `Needs your approval: ${job.action.summary.toLowerCase()}` : "Finished. Accept this draft?", 0, { status: "waiting", waitingFor: "approve" });
      send({ type: "task", task: structuredClone(t) });
      return;
    }
    await finish(t, job, send);
  }
  async function finish(t: Json, job: Job, send: Send) {
    const kind = kindOf(t.agentId), r = s.records[kind];
    if (job.file && !s.files[kind].some((f) => f.name === job.file)) s.files[kind].unshift({ name: job.file, savedAt: now(), content: job.output });
    if (job.picture && !s.gallery.some((g) => g.urls[0] === job.picture!.url)) s.gallery.unshift({ id: uid(), kind: "image", prompt: job.picture.prompt, status: "completed", urls: [job.picture.url], usd: 0, createdAt: now() });
    r.done += 1; if (!job.badDraft) r.firstTryPasses += 1; r.spendUsd += job.usd;
    s.needs[kind].memory = Math.max(0.15, s.needs[kind].memory - 0.15);
    t.cost = { usd: job.usd, inputTokens: 0, outputTokens: 0, searches: 0 };
    spend(kind, "work", job.usd);
    await stage(t, send, "done", `${t.agentName}: ${job.title.toLowerCase()}, done.`, 0, { status: "done" });
    send({ type: "task", task: structuredClone(t) });
  }
  function work(body: Json) {
    if (body.op === "rung") {
      const k = kindOf(String(body.agent));
      if (!isAgent(k)) return json({ error: "Unknown agent." }, 404);
      s.records[k].rung = Number(body.rung) === 1 ? 1 : 2;
      return json({ record: s.records[k] });
    }
    if (body.op === "create") {
      const kind = kindOf(String(body.agent));
      const job = JOBS.find((j) => j.agent === kind && j.brief === body.brief);
      if (!job) return json({ error: "The demo only plays its sample jobs. Pick one from the list." }, 400);
      const t: Json = {
        id: uid(), agentId: `kind:${kind}`, agentName: titleOf(kind), brief: job.brief, path: job.path, stage: "brief", status: "running",
        attempts: [], actions: [], rung: s.records[kind].rung, events: [], cost: { usd: 0, inputTokens: 0, outputTokens: 0, searches: 0 }, stageMs: {}, createdAt: now(),
      };
      s.tasks.unshift(t); s.jobOf[t.id] = job; s.records[kind].tasks += 1;
      return sse(async (send) => {
        send({ type: "task", task: structuredClone(t) });
        await stage(t, send, "brief", "Reading the brief…", 1500);
        if (job.path === "light") return build(t, job, send);
        t.restatement = { goal: job.goal, outcome: job.outcome, assumptions: job.assumptions };
        await stage(t, send, "restate", "Did I get this right?", 0, { status: "waiting", waitingFor: "confirm" });
        send({ type: "task", task: structuredClone(t) });
      });
    }
    if (body.op === "decide") {
      const t = s.tasks.find((x) => x.id === body.taskId);
      if (!t) return json({ error: "No such work order." }, 404);
      const job = s.jobOf[t.id];
      return sse(async (send) => {
        switch (body.action) {
          case "cancel": await stage(t, send, t.stage, "Cancelled.", 0, { status: "cancelled" }); break;
          case "reject":
            t.actions.forEach((a: Json) => { a.state = "rejected"; });
            await stage(t, send, "approve", "Rejected. Nothing was sent.", 0, { status: "rejected" });
            break;
          case "approve": {
            const ids: string[] = body.ids ?? [];
            t.actions.forEach((a: Json) => { const yes = ids.includes(a.id); a.state = yes ? "approved" : "rejected"; a.note = yes ? "Demo: nothing was really sent." : "Not sent."; });
            await finish(t, job, send);
            break;
          }
          default: await build(t, job, send); // confirm, or a correction (the script stays the same)
        }
        send({ type: "task", task: structuredClone(t) });
      });
    }
    return json({ error: "Unknown operation." }, 400);
  }

  // ---- One agent: talk, practice calls, contacts ------------------------------------------------
  async function agent(kind: DemoAgent, method: string, body: Json) {
    if (method === "GET") {
      return json({ agent: KINDS.find((k) => k.id === kind), owner: "", contacts: s.contacts, calls: [...s.calls].reverse(), history: s.history[kind] });
    }
    switch (body.op) {
      case "contacts": s.contacts = body.contacts ?? []; return json({ contacts: s.contacts });
      case "forget": s.history[kind] = []; return json({ ok: true });
      case "talk": {
        await wait(900);
        const text = String(body.text ?? "");
        const reply = TALK[kind].find((x) => x.q === text)?.a ?? TALK_FALLBACK;
        s.history[kind].push({ role: "user", content: text }, { role: "assistant", content: reply });
        spend(kind, "chat", 0.01);
        return json({ reply, sources: [], used: [] });
      }
      case "call": {
        await wait(800);
        let call = s.calls.find((c) => c.id === body.callId && !c.endedAt);
        if (!call) {
          call = { id: uid(), startedAt: now(), callerId: body.callerId || "Unknown number", transcript: [{ from: "secretary", text: CALL_HELLO }] };
          s.calls.push(call); s.callScript[call.id] = { script: null, turn: 0 };
          return json({ callId: call.id, reply: CALL_HELLO, action: "continue", category: "unknown", ended: false });
        }
        const said = String(body.text ?? ""), st = s.callScript[call.id];
        call.transcript.push({ from: "caller", text: said });
        st.script ??= CALLS.find((c) => c.turns[0].caller === said) ?? CALLS.find((c) => c.test.test(said)) ?? null;
        let reply: string, end: CallScript["end"] | null = null;
        if (st.script) {
          reply = st.script.turns[st.turn].reply;
          st.turn += 1;
          if (st.turn >= st.script.turns.length) end = st.script.end;
        } else if (st.turn === 0) {
          st.turn = 1; reply = "Thank you. Can you tell me a little more, and how you know them?";
        } else {
          reply = "Thank you. I'll pass that along. Goodbye.";
          end = { action: "take-message", category: "unknown", summary: `Left a message: "${said.slice(0, 120)}"` };
          st.turn = 0;
        }
        call.transcript.push({ from: "secretary", text: reply });
        if (end) { Object.assign(call, end, { endedAt: now() }); spend("secretary", "call", 0.01); }
        return json({ callId: call.id, reply, action: end?.action ?? "continue", category: end?.category ?? "unknown", summary: end?.summary ?? "", ended: Boolean(end) });
      }
    }
    return json({ error: "Unknown operation." }, 400);
  }

  // ---- Agent life -------------------------------------------------------------------------------
  const growthOf = (k: DemoAgent) => ({ agentId: `kind:${k}`, name: titleOf(k), notes: [], lessons: [], teammates: {}, skills: {}, log: s.log[k] });
  const lifeBudget = () => { const used = s.spend.filter((e) => e.activity === "growth").reduce((n, e) => n + e.usd, 0); return { capUsd: s.capUsd, spentUsd: used, leftUsd: Math.max(0, s.capUsd - used), min: 0.25, max: 10, canEdit: true }; };
  function growth(method: string, q: URLSearchParams, body: Json) {
    if (method === "GET") {
      if (q.get("budget")) return json(lifeBudget());
      if (q.get("status")) return json({ agents: hired().filter(isAgent).map((k) => ({ agentId: `kind:${k}`, name: titleOf(k), needs: s.needs[k], backlog: 0 })) });
      const k = kindOf(q.get("agent") ?? "");
      return isAgent(k) ? json({ growth: growthOf(k), needs: s.needs[k], backlog: 0, rung: s.records[k].rung }) : json({ error: "Unknown agent." }, 404);
    }
    if (body.op === "budget") { s.capUsd = Number(body.capUsd) || 1; return json(lifeBudget()); }
    if (body.op === "visit") {
      const k = kindOf(String(body.agentId)), lines = VISITS[body.venue];
      if (!isAgent(k) || !lines) return json({ outcome: null });
      const need = body.venue === "library" ? "memory" : body.venue === "gym" ? "practice" : body.venue === "coffee" ? "teamwork" : "energy";
      if (s.needs[k][need] > 0.65) return json({ outcome: null });
      s.needs[k][need] = 0.95;
      const activity = body.venue === "library" ? "study" : body.venue === "gym" ? "play" : body.venue === "coffee" ? "huddle" : "sleep";
      const summary = lines[Math.floor(Math.random() * lines.length)], usd = activity === "sleep" ? 0 : 0.01;
      if (usd) spend(k, "growth", usd);
      s.log[k].push({ at: now(), activity, summary, usd });
      return json({ outcome: { agentId: `kind:${k}`, name: titleOf(k), activity, partner: body.partner, summary, lessons: [], usd } });
    }
    return json({ outcome: null });
  }

  function usage() {
    const f = funds(), day = now().slice(0, 10);
    const byAgent: Json = {}, byActivity: Json = {};
    for (const e of s.spend) { (byAgent[e.agent] ??= { name: titleOf(e.agent), usd: 0 }).usd += e.usd; byActivity[e.activity] = (byActivity[e.activity] ?? 0) + e.usd; }
    const u = { month: f.month, totalUsd: f.spentUsd, calls: s.spend.length, inputTokens: 0, outputTokens: 0, searches: 0, byAgent, byActivity, days: { [day]: f.spentUsd } };
    return { funds: f, month: f.month, householdUsd: f.spentUsd, members: [{ ...GUEST, usage: u }], activityLabels: LABELS, canEdit: true, limits: { min: 1, max: 1000 } };
  }

  async function handle(url: URL, method: string, body: Json): Promise<Response> {
    const p = url.pathname, q = url.searchParams;
    if (p === "/api/household") return json({ members: [GUEST], current: GUEST });
    if (p === "/api/rooms") {
      if (method === "POST") {
        if (body.op === "save") s.save = String(body.save);
        if (body.op === "occupants") s.occupants = (JSON.parse(body.occupants).rooms ?? []).filter((o: Json) => isAgent(o.kind));
        if (body.op === "hire") {
          const d = s.defaults.find((x) => x.kind === body.kind);
          if (!d) return json({ error: "Unknown agent type." }, 404);
          if (!hired().includes(d.kind)) s.occupants = [...s.occupants.filter((o) => o.roomId !== d.roomId), d];
          return json({ ...roomsPayload(), placed: true, reason: "" });
        }
      }
      return json(roomsPayload());
    }
    if (p === "/api/objects") {
      if (body.op === "place" && !s.placed.length) s.placed.push({ object: "telephone", agent: "secretary", placedAt: now() });
      if (body.op === "remove") s.placed = [];
      const easel = hired().includes("art-director") ? [{ object: "easel", agent: "art-director", placedAt: "" }] : [];
      const cabinet = hired().includes("hr-generalist") ? [{ object: "filing-cabinet", agent: "hr-generalist", placedAt: "" }] : [];
      return json({
        catalog: [{ id: "telephone", label: "Telephone", description: "", deploy: { ability: "phone-line", label: "Phone line", agents: ["secretary"], about: "The Secretary answers the calls you'd rather not take.", setup: "In the demo you play the caller. In the full version she gets a real number." } }],
        placed: [...s.placed, ...easel, ...cabinet], hired: hired(),
      });
    }
    if (p === "/api/usage") {
      if (method === "POST") { if (body.monthlyBudgetUsd) s.budgetUsd = Number(body.monthlyBudgetUsd); if (typeof body.stopAtBudget === "boolean") s.stopAtBudget = body.stopAtBudget; }
      return json(usage());
    }
    if (p === "/api/work") {
      if (method === "POST") return work(body);
      if (q.get("funds")) return json(funds());
      const k = kindOf(q.get("agent") ?? "");
      if (!isAgent(k)) return json({ error: "Unknown agent." }, 404);
      const checks = [...new Set(JOBS.filter((j) => j.agent === k).flatMap((j) => j.checks))];
      return json({
        agent: { id: `kind:${k}`, name: titleOf(k), title: titleOf(k), specialty: "Demo agent", model: "scripted", checks, tools: TOOLS, judge: { provider: "demo", model: "scripted reviewer" }, path: "auto" },
        record: s.records[k], owner: "", tasks: structuredClone(s.tasks.filter((t) => t.agentId === `kind:${k}`)),
      });
    }
    if (p === "/api/growth") return growth(method, q, body);
    if (p === "/api/files") return json({ files: s.files[q.get("agent") as DemoAgent] ?? [] });
    if (p === "/api/skills") return json({ drawers: [], credits: "" });
    if (p === "/api/art") return method === "GET" ? json({ configured: true, video: false, imageUsd: 0, videoUsd: null, gallery: s.gallery }) : json({ error: "The demo can't make new pictures." }, 400);
    if (p === "/api/weather") return json({ home: null, now: null });
    const m = p.match(/^\/api\/agents\/([a-z-]+)$/);
    if (m && isAgent(m[1])) return agent(m[1], method, body);
    return json({ error: "That isn't part of the demo." }, 404);
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return real(input, init);
    let body: Json = {};
    try { body = typeof init?.body === "string" ? JSON.parse(init.body) : {}; } catch { /* no body */ }
    return handle(url, (init?.method ?? "GET").toUpperCase(), body);
  };
  return () => { window.fetch = real; };
}
