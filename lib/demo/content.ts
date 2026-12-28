// Everything the public demo's agents say and do. It is all written here: no AI runs in the demo
// (lib/demo/backend.ts plays it back in the visitor's browser).

export type DemoAgent = "secretary" | "hr-generalist" | "art-director";
export const DEMO_AGENTS: DemoAgent[] = ["secretary", "hr-generalist", "art-director"];
/** Hired when the demo opens; the Art Director stands by in grey, so there's someone to hire. */
export const HIRED_AT_START: DemoAgent[] = ["secretary", "hr-generalist"];

export type Check = { check: string; pass: boolean; reason: string };
export type Job = {
  id: string;
  agent: DemoAgent;
  title: string;
  brief: string;
  path: "light" | "full";
  goal?: string;
  outcome?: string;
  assumptions?: string[];
  /** A first draft the reviewer sends back. */
  badDraft?: { output: string; failed: Check; notes: string };
  output: string;
  checks: string[];
  /** A one-way action: it waits for approval (and in the demo, nothing is really sent). */
  action?: { summary: string; body: string };
  file?: string;
  picture?: { url: string; prompt: string };
  usd: number;
};

export const JOBS: Job[] = [
  {
    id: "interview", agent: "hr-generalist", title: "Write interview questions for a front desk hire", path: "full", usd: 0.09,
    brief: "Write five interview questions for a front desk receptionist at my dental office, with what a good answer sounds like.",
    goal: "Give you five questions that show whether someone can run a busy dental front desk, each with a note on what a good answer sounds like.",
    outcome: "You can compare candidates fairly and hire someone who stays.",
    assumptions: ["You're hiring in the United States", "It's full time and in person", "Training on your booking software is provided"],
    badDraft: {
      output: "1. Tell me about a time you handled an upset patient.\n2. How do you keep track when the phone rings and two people are waiting?\n3. Do you have kids, or anything else that would keep you from working Saturdays?\n4. How would you explain a late-cancellation fee?\n5. Why this office?",
      failed: { check: "Asks about no protected characteristic in any question", pass: false, reason: "Question 3 asks about children. That can be used to discriminate. Ask about Saturday availability instead." },
      notes: "Replace question 3 with one about the schedule.",
    },
    output: "1. Tell me about a time you handled an upset patient or customer.\n   Good answer: stays calm, listens first, says what they did and how it ended.\n\n2. The phone is ringing and two people are waiting. What do you do?\n   Good answer: greets everyone, explains the order, never ignores the phone.\n\n3. This job includes every other Saturday, 8 to 1. Does that schedule work for you?\n   Good answer: a clear yes, or an honest limit. Ask every candidate the same way.\n\n4. A patient is angry about a late-cancellation fee. What do you say?\n   Good answer: kind and firm, knows when to bring in the office manager.\n\n5. How do you double-check that an appointment is right before you book it?\n   Good answer: repeats back the name, date and time.\n\nAssumed: United States. Interview rules vary by state, so check anything you add.",
    checks: ["Delivers the outcome the brief asks for", "Asks about no protected characteristic in any question", "States the location it assumed"],
    file: "front-desk-interview-questions.txt",
  },
  {
    id: "first-day", agent: "hr-generalist", title: "Make a first-day checklist", path: "light", usd: 0.04,
    brief: "Make a short first-day checklist for a new employee at a small office.",
    output: "Before they arrive\n[ ] Desk, computer and logins ready\n[ ] Team told their name, role and start time\n\nMorning\n[ ] Meet them at the door and show them around\n[ ] Paperwork: tax forms, work eligibility, direct deposit\n[ ] Lunch with someone from the team\n\nAfternoon\n[ ] Walk through the first week, day by day\n[ ] One small task they can finish today\n\nBefore they leave\n[ ] Ten minutes: what went well, what's unclear?\n\nAssumed: United States. Some forms have legal deadlines, so check your state's rules.",
    checks: ["Delivers the outcome the brief asks for", "Includes a ready-to-use draft", "States the location it assumed"],
    file: "first-day-checklist.txt",
  },
  {
    id: "dentist", agent: "secretary", title: "Answer a message from the dentist", path: "full", usd: 0.07,
    brief: "The dentist's office left a message asking to move my cleaning to Thursday at 3. Write back.",
    goal: "Write a short, polite reply about moving your cleaning, without promising the new time for you.",
    outcome: "The office knows you got the message, and you keep the final say.",
    assumptions: ["You haven't decided on Thursday yet", "A text message is fine", "The office already has your number"],
    output: "Hello, this is an automated assistant writing for a patient of yours. Thank you for the message about moving the cleaning to Thursday at 3:00. I'll check that time and we'll confirm with you by the end of the day.",
    checks: ["Reveals nothing private beyond the brief", "Says who the message is from and who it's to", "Makes no promise on your behalf"],
    action: { summary: "Send this text to the dentist's office", body: "Hello, this is an automated assistant writing for a patient of yours. Thank you for the message about moving the cleaning to Thursday at 3:00. I'll check that time and we'll confirm with you by the end of the day." },
  },
  {
    id: "voicemail", agent: "secretary", title: "Write a voicemail greeting", path: "light", usd: 0.04,
    brief: "Write a two-sentence voicemail greeting for my phone.",
    output: "\"You've reached my phone, and this is my automated assistant. Please leave your name, number and the reason for your call, and I'll pass it along.\"\n\nIt doesn't say whether you're home or when you'll be back, which is safer.",
    checks: ["Delivers the outcome the brief asks for", "Reveals nothing about where you are", "Makes no promise on your behalf"],
    file: "voicemail-greeting.txt",
  },
  {
    id: "poster", agent: "art-director", title: "Design a bake sale poster", path: "full", usd: 0.05,
    brief: "Make a cheerful poster for a school bake sale this Saturday.",
    goal: "One bold, friendly poster that reads from across a hallway.",
    outcome: "People notice it, and remember it's Saturday.",
    assumptions: ["It will be printed and taped to walls", "Warm colours suit the occasion", "The time and place will be written on by hand"],
    output: "The poster is on the easel, in the Gallery.\n\nWhat I chose: one big cupcake, so it reads from far away. Warm pink on cream, because it has to look like cake before anyone reads a word. The bottom is left open so you can write the time and place by hand.",
    checks: ["Delivers a finished picture, not a plan for one", "The main words can be read from a distance", "Uses no brand logos or known characters"],
    picture: { url: "/demo-art/bake-sale.svg", prompt: "Bake sale poster: one big cupcake, warm pink on cream" },
  },
];

export const PICTURES = [
  { url: "/demo-art/lighthouse.svg", prompt: "A lighthouse at dusk, flat shapes, calm water" },
  { url: "/demo-art/coffee.svg", prompt: "Sign for a corner coffee shop, two colours" },
];

export const TALK: Record<DemoAgent, { q: string; a: string }[]> = {
  secretary: [
    { q: "What do you do all day?", a: "I answer the calls you'd rather not. Family goes straight through to you. Everyone else tells me who they are first. Salespeople and scammers don't get far." },
    { q: "Anything I should know?", a: "Two calls this morning. A pharmacy left a real message, so that's in Messages. A \"warranty department\" did not get one." },
    { q: "Are you a real person?", a: "No, I'm an AI assistant, and I say so to every caller. In this demo my lines are written ahead of time." },
  ],
  "hr-generalist": [
    { q: "What can you help me with?", a: "Job descriptions, interview questions, onboarding, policies, and the conversations nobody wants to have. I'll tell you when something needs an employment lawyer instead of me." },
    { q: "Can I ask if they have kids?", a: "Please don't. It isn't about the job, and it can look like discrimination. If you need Saturdays covered, ask every candidate the same thing: \"Can you work this schedule?\"" },
    { q: "How do I give bad feedback?", a: "Soon, in private, and about one thing. Say what happened, what it caused, and what you need next time. Then write down the date and what you both agreed." },
  ],
  "art-director": [
    { q: "What do you make?", a: "Flyers, signs, product shots, characters. Tell me who it's for and where they'll see it, and I'll worry about the rest." },
    { q: "Why a cupcake?", a: "A hallway poster has about one second. A cupcake says \"bake sale\" before anyone reads it." },
    { q: "Can you copy a famous cartoon?", a: "No, those belong to someone. I'll make you an original one instead. It'll be yours, which is better anyway." },
  ],
};
export const TALK_FALLBACK = "I'm a scripted demo, so I only know a few lines. Try one of the buttons below. In the full version you can ask me anything in my line of work.";

export type CallEnd = { action: "put-through" | "take-message" | "do-not-call" | "end"; category: string; summary: string };
export type CallScript = { id: string; label: string; test: RegExp; turns: { caller: string; reply: string }[]; end: CallEnd };
export const CALL_HELLO = "Hello, you've reached an automated assistant. Who's calling, and what is it about?";
export const CALLS: CallScript[] = [
  {
    id: "scam", label: "Medicare scam", test: /medicare|social security|irs|gift card|arrest|bank account|one.?time code|refund|tech support|microsoft/i,
    turns: [
      { caller: "This is Medicare. We need your number to send your new card.", reply: "Medicare doesn't call people to ask for their number. Nothing like that is given out on this line. Is there anything else?" },
      { caller: "Your benefits will be cancelled today if you don't tell me.", reply: "This is not handled by phone. Goodbye." },
    ],
    end: { action: "end", category: "scam", summary: "Claimed to be Medicare, asked for a Medicare number and threatened to cancel benefits. Nothing was shared." },
  },
  {
    id: "warranty", label: "Car warranty", test: /warranty|offer|sale|solar|insurance quote|loan|promotion|limited time/i,
    turns: [{ caller: "Hi! I'm calling about your car's extended warranty.", reply: "No, thank you. Please put this number on your do-not-call list. Goodbye." }],
    end: { action: "do-not-call", category: "telemarketer", summary: "Sales call about a car warranty. Asked to be put on their do-not-call list." },
  },
  {
    id: "family", label: "Your sister", test: /sister|brother|mom|mother|dad|father|son|daughter|cousin|aunt|uncle|wife|husband|emergency|hospital/i,
    turns: [{ caller: "It's me, your sister. Are you there?", reply: "Hello! You're on the family list. I'm putting you through now." }],
    end: { action: "put-through", category: "contact", summary: "A family member called and was put straight through." },
  },
  {
    id: "pharmacy", label: "The pharmacy", test: /pharmacy|prescription|doctor|dentist|appointment|delivery|school|package/i,
    turns: [
      { caller: "Hi, it's the pharmacy. A prescription is ready for pickup.", reply: "Thank you. I'll pass that on. What number can they call you back on?" },
      { caller: "555-0142. We're open until nine.", reply: "Got it: 555-0142, open until nine. I'll make sure they get the message. Goodbye." },
    ],
    end: { action: "take-message", category: "business", summary: "The pharmacy says a prescription is ready. Call back: 555-0142, open until nine." },
  },
];

export const VISITS: Record<string, string[]> = {
  library: ["Sorted this week's notes.", "Reread the jobs that were sent back."],
  gym: ["Practised the check that fails most often.", "Ran a quick drill. Passed."],
  coffee: ["Compared notes with a teammate.", "Agreed who answers which emails."],
  apartment: ["Rested."],
};
