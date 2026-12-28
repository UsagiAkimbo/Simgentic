"use client";

import { useEffect, useState } from "react";
import Office from "@/components/Office";
import { DemoProvider } from "@/lib/demo/context";
import { installDemoBackend } from "@/lib/demo/backend";

/** Swaps in the in-browser backend first, then opens the office on top of it. */
export default function DemoOffice() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const undo = installDemoBackend();
    setReady(true);
    return () => { setReady(false); undo(); };
  }, []);
  return ready ? <DemoProvider value={true}><Office demo /></DemoProvider> : <main className="h-[100dvh] bg-slate-950" />;
}
