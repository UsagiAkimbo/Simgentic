"use client";

export default function DemoWelcome({ onJob, onCall, onClose }: { onJob: () => void; onCall: () => void; onClose: () => void }) {
  const option = "w-full rounded-xl bg-slate-800 px-4 py-3 text-left hover:bg-slate-700";
  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center">
      <div role="dialog" aria-label="Welcome to Simgentic" className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-slate-900 p-5 text-slate-100 shadow-2xl ring-1 ring-white/10 sm:rounded-2xl">
        <h1 className="text-xl font-semibold">Your AI agents have an office now</h1>
        <p className="mb-4 mt-1 text-sm text-slate-300">Each one has a room and one job. Tap an agent to put it to work.</p>
        <div className="space-y-2">
          <button type="button" className={option} onClick={onJob}>
            <b className="block">Give HR a job</b>
            <span className="text-sm text-slate-300">Watch the reviewer catch a question you shouldn&apos;t ask.</span>
          </button>
          <button type="button" className={option} onClick={onCall}>
            <b className="block">Try to scam the Secretary</b>
            <span className="text-sm text-slate-300">You play the caller. See how far you get.</span>
          </button>
          <button type="button" className="w-full rounded-xl bg-sky-500 px-4 py-3 font-semibold text-slate-950 hover:bg-sky-400" onClick={onClose}>Look around</button>
        </div>
        <p className="mt-4 text-xs text-slate-400">This is a demo. The agents follow a script, no AI is running, and nothing you do is sent or saved.</p>
      </div>
    </div>
  );
}
