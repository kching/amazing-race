import { useCallback, useEffect, useRef, useState } from "react";
import { CAMERA_RESET_TWEEN_SECONDS } from "../render/scene";
import {
  DEFAULT_MAX_STEP_DISTANCE,
  DEFAULT_TRACK_LENGTH,
  RaceEngine,
  TICK_SECONDS,
  createMathRng,
  type Participant,
  type RaceState,
} from "../sim";

// Random UUIDs avoid collisions even across HMR reloads, where a module
// counter would restart at 1 while existing participants keep their ids.
const makeParticipant = (name: string): Participant => ({
  id: crypto.randomUUID(),
  name,
});

export interface RaceController {
  state: RaceState;
  trackLength: number;
  addParticipant(name: string): void;
  /** Parses comma- and/or newline-separated names (trimmed) in one batch. */
  addParticipantsBatch(csvNames: string): void;
  removeParticipant(id: string): void;
  renameParticipant(id: string, name: string): void;
  start(): void;
  reset(): void;
}

/**
 * Owns the pure RaceEngine plus its wall-clock tick scheduler. The render
 * loop lives entirely inside TortoiseRaceScene; this hook only advances the
 * simulation on fixed clamped ticks (invariant #4).
 */
export const useRaceController = (): RaceController => {
  const engineRef = useRef<RaceEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new RaceEngine({
      trackLength: DEFAULT_TRACK_LENGTH,
      maxStepDistance: DEFAULT_MAX_STEP_DISTANCE,
      rng: createMathRng(),
    });
  }
  const engine = engineRef.current;

  const [state, setState] = useState<RaceState>(() => ({ ...engine.getState() }));
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef(0);
  const accumulatorRef = useRef(0);
  /** Pending auto-start while the camera glides back for a rematch. */
  const pendingStartTimerRef = useRef<number | null>(null);

  const publish = useCallback(() => {
    setState({ ...engine.getState() });
  }, [engine]);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    accumulatorRef.current = 0;
  }, []);

  const loop = useCallback(
    (now: number) => {
      const delta = Math.min((now - lastTimeRef.current) / 1000, 0.25); // clamp catch-up
      lastTimeRef.current = now;
      accumulatorRef.current += delta;

      let ticked = false;
      // Fixed ticks decoupled from display pacing; cap steps to avoid spirals.
      let steps = 0;
      while (
        accumulatorRef.current >= TICK_SECONDS &&
        steps < 5 &&
        engine.getState().phase === "running"
      ) {
        engine.tick();
        accumulatorRef.current -= TICK_SECONDS;
        steps += 1;
        ticked = true;
      }
      if (ticked) publish();

      if (engine.getState().phase === "running") {
        rafRef.current = requestAnimationFrame(loop);
      } else {
        rafRef.current = null;
        accumulatorRef.current = 0;
      }
    },
    [engine, publish],
  );

  useEffect(() => {
    return () => {
      stopLoop();
      if (pendingStartTimerRef.current !== null) {
        clearTimeout(pendingStartTimerRef.current);
        pendingStartTimerRef.current = null;
      }
    };
  }, [stopLoop]);

  const addParticipant = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (trimmed.length === 0) return;
      engine.setParticipants([...engine.getState().participants, makeParticipant(trimmed)]);
      publish();
    },
    [engine, publish],
  );

  const addParticipantsBatch = useCallback(
    (rawNames: string) => {
      // Commas keep the quick inline syntax; newlines support pasted blocks.
      const names = rawNames
        .split(/[,\n\r]/)
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
      if (names.length === 0) return;
      engine.setParticipants([
        ...engine.getState().participants,
        ...names.map(makeParticipant),
      ]);
      publish();
    },
    [engine, publish],
  );

  const removeParticipant = useCallback(
    (id: string) => {
      engine.setParticipants(
        engine.getState().participants.filter((p) => p.id !== id),
      );
      publish();
    },
    [engine, publish],
  );

  const renameParticipant = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (trimmed.length === 0) return;
      engine.setParticipants(
        engine.getState().participants.map((p) =>
          p.id === id ? { ...p, name: trimmed } : p,
        ),
      );
      publish();
    },
    [engine, publish],
  );

  const start = useCallback(() => {
    // Ignore clicks while a delayed rematch start is still gliding in.
    if (pendingStartTimerRef.current !== null) return;
    // A rematch after a finished race first needs the camera to glide back
    // from the winner close-up; reset into setup, then launch once the
    // re-frame tween has had its full duration.
    const isRematch = engine.getState().phase === "finished";
    if (!isRematch) {
      engine.start();
      accumulatorRef.current = 0;
      lastTimeRef.current = performance.now();
      publish();
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(loop);
      }
      return;
    }
    engine.reset();
    publish();
    pendingStartTimerRef.current = window.setTimeout(() => {
      pendingStartTimerRef.current = null;
      engine.start();
      accumulatorRef.current = 0;
      lastTimeRef.current = performance.now();
      publish();
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(loop);
      }
    }, CAMERA_RESET_TWEEN_SECONDS * 1000);
  }, [engine, loop, publish]);

  const reset = useCallback(() => {
    // Cancel any in-flight delayed start so it can't fire after a manual
    // reset.
    if (pendingStartTimerRef.current !== null) {
      clearTimeout(pendingStartTimerRef.current);
      pendingStartTimerRef.current = null;
    }
    stopLoop();
    engine.reset();
    publish();
  }, [engine, publish, stopLoop]);

  return {
    state,
    trackLength: DEFAULT_TRACK_LENGTH,
    addParticipant,
    removeParticipant,
    addParticipantsBatch,
    renameParticipant,
    start,
    reset,
  };
};