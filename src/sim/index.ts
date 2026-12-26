export { RaceEngine } from "./engine";
export type {
  Participant,
  RaceConfig,
  RacePhase,
  RaceState,
  TickOutcome,
} from "./engine";
export { orderByInitiative, rollDistance, rollInitiative } from "./rolls";
export {
  createMathRng,
  createScriptedRng,
  createSeededRng,
  type Rng,
} from "./rng";

// Comically short track: tortoises barely shuffle. With maxStepDistance 0.8
// (avg step 0.4) the 5 m race lasts ~12 ticks ≈ 11 s at TICK_SECONDS 0.9.
export const DEFAULT_TRACK_LENGTH = 5;
export const DEFAULT_MAX_STEP_DISTANCE = 0.8;
export const TICK_SECONDS = 0.9;