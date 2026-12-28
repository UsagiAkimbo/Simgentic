import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-xl font-semibold">There&apos;s no room here</h1>
      <p className="text-sm text-slate-400">That page doesn&apos;t exist.</p>
      <Link href="/" className="rounded-lg bg-sky-500 px-4 py-2 font-semibold text-slate-950">Back to the office</Link>
    </main>
  );
}
