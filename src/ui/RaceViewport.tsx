import { useEffect, useRef } from "react";
import { TortoiseRaceScene } from "../render/scene";
import type { RaceState } from "../sim/engine";

/**
 * Fullscreen mount for the imperative Three.js scene. Pushes race snapshots
 * into it; all WebGL resources are disposed on unmount (invariant #5) — safe
 * under StrictMode double-mounting. The requestAnimationFrame loop lives
 * inside TortoiseRaceScene; React never subscribes to per-frame state.
 */
export function RaceViewport({
  trackLength,
  state,
}: {
  trackLength: number;
  state: RaceState;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<TortoiseRaceScene | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scene = new TortoiseRaceScene({ container, trackLength });
    sceneRef.current = scene;
    scene.syncState(stateRef.current);
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [trackLength]);

  useEffect(() => {
    sceneRef.current?.syncState(state);
  }, [state]);

  return <div ref={containerRef} className="fixed inset-0" />;
}