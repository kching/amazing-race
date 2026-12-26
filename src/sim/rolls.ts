import type { Rng } from "./rng";

/** Roll 1: initiative value in [0, 1). Lower acts first. */
export const rollInitiative = (rng: Rng): number => {
  const value = rng.nextFloat();
  assertUnitInterval(value);
  return value;
};

/**
 * Roll 2: step distance in [0, maxStepDistance]. Zero steps are legal and
 * leave the tortoise where it stands.
 */
export const rollDistance = (rng: Rng, maxStepDistance: number): number => {
  assertPositiveFinite(maxStepDistance, "maxStepDistance");
  const value = rng.nextFloat() * maxStepDistance;
  if (value < 0 || value > maxStepDistance) {
    throw new Error(`Distance roll ${String(value)} out of bounds.`);
  }
  return value;
};

/**
 * Orders tortoises by ascending initiative. Sort is stable, so equal floats
 * fall back to input order, keeping evaluation fully deterministic.
 */
export const orderByInitiative = (
  entries: ReadonlyArray<{ id: string; initiative: number }>,
): string[] =>
  [...entries]
    .sort((a, b) => a.initiative - b.initiative)
    .map((entry) => entry.id);

const assertUnitInterval = (value: number): void => {
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new Error(`Initiative roll ${String(value)} outside [0, 1).`);
  }
};

const assertPositiveFinite = (value: number, label: string): void => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number.`);
  }
};