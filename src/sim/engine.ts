/**
 * Pure sequential tick engine for the tortoise race.
 *
 * Per tick (invariant #2):
 *  1. Roll initiative for every active tortoise; sort ascending (lowest first).
 *  2. Evaluate Roll 2 (distance >= 0) one tortoise at a time in that order.
 *  3. Stop immediately on the first tortoise to cross/reach the finish line.
 *     Never defer to a tie-breaker.
 */

import type { Rng } from "./rng";

export interface Participant {
  readonly id: string;
  readonly name: string;
}

export type RacePhase = "setup" | "running" | "finished";

export interface TickOutcome {
  readonly tickNumber: number;
  /** Tortoise ids in acting order (ascending initiative). */
  readonly order: readonly string[];
  /** Distance stepped this tick, keyed by tortoise id. */
  readonly steps: ReadonlyMap<string, number>;
  /** Set when someone crossed the finish line this tick. */
  readonly winnerId: string | null;
}

export interface RaceState {
  readonly phase: RacePhase;
  readonly participants: readonly Participant[];
  readonly distances: ReadonlyMap<string, number>;
  readonly winnerId: string | null;
  readonly tickCount: number;
  readonly lastOutcome: TickOutcome | null;
}

export interface RaceConfig {
  /** Positive finite finish-line distance. */
  readonly trackLength: number;
  /** Positive finite cap on a single step roll. */
  readonly maxStepDistance: number;
  /** Injectable RNG so tests control bounds and ordering. */
  readonly rng: Rng;
}

const assertPositiveFinite = (value: number, label: string): void => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number.`);
  }
};

export class RaceEngine {
  private state: RaceState;
  private config: RaceConfig;

  constructor(config: RaceConfig) {
    assertPositiveFinite(config.trackLength, "trackLength");
    assertPositiveFinite(config.maxStepDistance, "maxStepDistance");
    this.config = { ...config };
    this.state = {
      phase: "setup",
      participants: [],
      distances: new Map(),
      winnerId: null,
      tickCount: 0,
      lastOutcome: null,
    };
  }

  getState(): RaceState {
    return this.state;
  }

  setParticipants(participants: readonly Participant[]): void {
    if (this.state.phase === "running") {
      throw new Error("Cannot change participants while race is running.");
    }
    const ids = new Set<string>();
    for (const p of participants) {
      if (ids.has(p.id)) throw new Error(`Duplicate participant id: ${p.id}`);
      ids.add(p.id);
    }
    this.state = {
      ...this.state,
      participants: [...participants],
      distances: new Map(participants.map((p) => [p.id, 0])),
      phase: "setup",
      winnerId: null,
      tickCount: 0,
      lastOutcome: null,
    };
  }

  start(): void {
    if (this.state.participants.length < 1) {
      throw new Error("Need at least one participant to start.");
    }
    this.state = {
      ...this.state,
      phase: "running",
      distances: new Map(this.state.participants.map((p) => [p.id, 0])),
      winnerId: null,
      tickCount: 0,
      lastOutcome: null,
    };
  }

  reset(): void {
    this.state = {
      ...this.state,
      phase: "setup",
      distances: new Map(this.state.participants.map((p) => [p.id, 0])),
      winnerId: null,
      tickCount: 0,
      lastOutcome: null,
    };
  }

  /** Advance exactly one sequential tick. Returns outcome or null if not running. */
  tick(): TickOutcome | null {
    if (this.state.phase !== "running") return null;

    // Roll 1: initiative for all active tortoises
    const initiatives = this.state.participants.map((p) => ({
      id: p.id,
      initiative: this.config.rng.nextFloat(),
    }));
    // Sort ascending — lowest goes first. Array#sort is stable, so equal
    // floats fall back to roster order, keeping evaluation deterministic.
    initiatives.sort((a, b) => a.initiative - b.initiative);

    const steps = new Map<string, number>();
    let winnerId: string | null = null;

    // Roll 2 + move, one tortoise at a time; stop on first crosser
    const nextDistances = new Map(this.state.distances);
    for (const entry of initiatives) {
      const dist = this.config.rng.nextFloat() * this.config.maxStepDistance;
      const current = nextDistances.get(entry.id) ?? 0;
      const next = current + dist;
      steps.set(entry.id, dist);
      nextDistances.set(entry.id, next);
      if (next >= this.config.trackLength) {
        winnerId = entry.id;
        break; // No tie-breakers — immediate halt
      }
    }

    const outcome: TickOutcome = {
      tickNumber: this.state.tickCount + 1,
      order: initiatives.map((e) => e.id),
      steps,
      winnerId,
    };

    this.state = {
      ...this.state,
      distances: nextDistances,
      winnerId: winnerId ?? this.state.winnerId,
      tickCount: this.state.tickCount + 1,
      lastOutcome: outcome,
      phase: winnerId ? "finished" : "running",
    };

    return outcome;
  }

  get trackLength(): number {
    return this.config.trackLength;
  }
}