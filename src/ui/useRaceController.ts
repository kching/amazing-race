import { useCallback, useEffect, useRef, useState } from "react";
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
  /** Parses comma-separated names (each trimmed) and adds them in one batch. */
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

  useEffect(() => stopLoop, [stopLoop]);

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
    (csvNames: string) => {
      const names = csvNames
        .split(",")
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
    engine.start();
    accumulatorRef.current = 0;
    lastTimeRef.current = performance.now();
    publish();
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(loop);
    }
  }, [engine, loop, publish]);

  const reset = useCallback(() => {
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