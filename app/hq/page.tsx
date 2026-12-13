"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import UnityCanvas, { UnityCanvasHandle } from "@/components/UnityCanvas";

// Stage 1: Simgentic HQ. Boots the same Unity build as the home page, switches it to the HQ
// scene and hands it the city manifest (from /api/city). Unity announces "ready" once per
// scene: the first time we request the HQ scene, the second time the HQ is live.
const HQ_SCENE = "Simgentic_HQ";

export default function HQPage() {
  const unity = useRef<UnityCanvasHandle>(null);
  const manifest = useRef<string | null>(null);
  const readyCount = useRef(0);
  const [status, setStatus] = useState("Loading the city...");
  const [error, setError] = useState<string | null>(null);

  const pushManifest = useCallback(() => {
    if (manifest.current && readyCount.current > 0) {
      unity.current?.sendMessage("BridgeReceiver", "SetCityManifest", manifest.current);
    }
  }, []);

  useEffect(() => {
    fetch("/api/city", { cache: "no-store" })
      .then(async (r) => {
        if (r.status === 404) {
          throw new Error("No city data yet. Run: node scripts/import-claude-export.mjs");
        }
        if (!r.ok) throw new Error(`City data failed to load (${r.status}).`);
        manifest.current = await r.text();
        pushManifest();
      })
      .catch((e: Error) => setError(e.message));
  }, [pushManifest]);

  const onReady = useCallback(() => {
    readyCount.current += 1;
    pushManifest(); // held by BridgeReceiver until the tower exists
    if (readyCount.current === 1) {
      unity.current?.sendMessage("BridgeReceiver", "LoadScene", HQ_SCENE);
      setStatus("Opening HQ...");
    } else {
      setStatus("");
    }
  }, [pushManifest]);

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-slate-950">
      <UnityCanvas
        ref={unity}
        buildPath="/unity/Build"
        buildName="sprite-agent"
        compression="unityweb"
        onReady={onReady}
        onError={(m) => setError(m)}
      />
      {(status || error) && (
        <div className="pointer-events-none absolute left-3 top-3 max-w-[90vw] rounded-md bg-slate-900/80 px-3 py-2 text-xs">
          {error ? <span className="text-red-300">{error}</span> : <span className="text-slate-300">{status}</span>}
        </div>
      )}
    </main>
  );
}
