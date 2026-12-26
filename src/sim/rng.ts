/**
 * Injectable RNG interface for the race simulation.
 *
 * All initiative and distance rolls go through this interface so unit tests
 * can supply scripted or seeded sources (see invariant #3 in AGENTS.md).
 */
export interface Rng {
  /** Returns a float in [0, 1). */
  nextFloat(): number;
}

/** Deterministic default source built on the project's xorshift-style PRNG. */
import { createDeterministicRandom } from "../ecs/random";

export const createSeededRng = (seed: number): Rng => {
  if (!Number.isInteger(seed)) {
    throw new Error("Seed must be an integer.");
  }
  const deterministic = createDeterministicRandom(seed);
  return { nextFloat: () => deterministic.nextFloat() };
};

/** Non-deterministic source used when no seed is provided. */
export const createMathRng = (): Rng => ({
  nextFloat: () => Math.random(),
});

/** Test helper: yields the provided values in order, then throws. */
export const createScriptedRng = (values: readonly number[]): Rng => {
  let index = 0;
  return {
    nextFloat(): number {
      const value = values[index];
      if (value === undefined) {
        throw new Error("Scripted RNG exhausted unexpectedly.");
      }
      index += 1;
      return value;
    },
  };
};