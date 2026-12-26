export interface FixedStepResult {
  readonly steps: number;
  readonly interpolationAlpha: number;
  readonly backlogSeconds: number;
}

export interface FixedStepRunner {
  readonly stepSeconds: number;
  readonly maxStepsPerAdvance: number;
  advance(deltaSeconds: number): FixedStepResult;
  reset(backlogSeconds?: number): void;
}

export interface FixedStepOptions {
  readonly step?: (deltaSeconds: number) => void;
  readonly stepSeconds?: number;
  readonly maxStepsPerAdvance?: number;
}

export const createFixedStepRunner = (
  options: FixedStepOptions = {},
): FixedStepRunner => {
  const stepSeconds = options.stepSeconds ?? 1 / 60;
  const maxStepsPerAdvance = options.maxStepsPerAdvance ?? 5;
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new Error("stepSeconds must be a finite positive number.");
  }
  if (!Number.isInteger(maxStepsPerAdvance) || maxStepsPerAdvance < 1) {
    throw new Error("maxStepsPerAdvance must be a positive integer.");
  }
  let accumulator = 0;
  return {
    stepSeconds,
    maxStepsPerAdvance,
    advance: (deltaSeconds): FixedStepResult => {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
        throw new Error("deltaSeconds must be a finite, non-negative number.");
      }
      accumulator += deltaSeconds;
      let steps = 0;
      while (
        accumulator + Number.EPSILON >= stepSeconds &&
        steps < maxStepsPerAdvance
      ) {
        options.step?.(stepSeconds);
        accumulator -= stepSeconds;
        steps++;
      }
      return {
        steps,
        interpolationAlpha: Math.min(accumulator / stepSeconds, 1),
        backlogSeconds: accumulator,
      };
    },
    reset: (backlogSeconds = 0): void => {
      if (!Number.isFinite(backlogSeconds) || backlogSeconds < 0) {
        throw new Error(
          "backlogSeconds must be a finite, non-negative number.",
        );
      }
      accumulator = backlogSeconds;
    },
  };
};
