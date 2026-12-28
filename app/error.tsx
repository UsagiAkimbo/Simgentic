"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-xl font-semibold">Something broke</h1>
      <p className="text-sm text-slate-400">Your rooms and agents are saved. Try opening the office again.</p>
      <button type="button" onClick={reset} className="rounded-lg bg-sky-500 px-4 py-2 font-semibold text-slate-950">Try again</button>
    </main>
  );
}
