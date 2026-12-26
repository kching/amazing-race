import { describe, expect, test } from "bun:test";
import {
  createScriptedRng,
  createSeededRng,
  orderByInitiative,
  rollDistance,
  rollInitiative,
  RaceEngine,
  type Participant,
} from ".";

const PARTICIPANTS: readonly Participant[] = [
  { id: "a", name: "Athena" },
  { id: "b", name: "Bashful" },
  { id: "c", name: "Crush" },
];

describe("roll bounds", () => {
  test("initiative stays within [0, 1)", () => {
    const rng = createSeededRng(42);
    for (let i = 0; i < 10_000; i += 1) {
      const value = rollInitiative(rng);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  test("distance rolls are non-negative and bounded by maxStepDistance", () => {
    const rng = createSeededRng(7);
    const max = 5;
    for (let i = 0; i < 10_000; i += 1) {
      const value = rollDistance(rng, max);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(max);
    }
  });

  test("rejects invalid config values", () => {
    expect(() => new RaceEngine({ trackLength: 0, maxStepDistance: 1, rng: createSeededRng(1) })).toThrow();
    expect(() => new RaceEngine({ trackLength: -3, maxStepDistance: 1, rng: createSeededRng(1) })).toThrow();
    expect(() => new RaceEngine({ trackLength: 10, maxStepDistance: Number.POSITIVE_INFINITY, rng: createSeededRng(1) })).toThrow();
  });
});

describe("initiative ordering", () => {
  test("sorts ascending — lowest acts first", () => {
    const order = orderByInitiative([
      { id: "slow-poke", initiative: 0.9 },
      { id: "quickstep", initiative: 0.1 },
      { id: "middleton", initiative: 0.5 },
    ]);
    expect(order).toEqual(["quickstep", "middleton", "slow-poke"]);
  });

  test("tick acts in ascending initiative order", () => {
    // Initiatives 0.8, 0.2, 0.5 -> order b, c, a. Distances all huge so b wins on its turn.
    const rng = createScriptedRng([0.8, 0.2, 0.5, 0.99, 0.99, 0.99]);
    const engine = new RaceEngine({
      trackLength: 10,
      maxStepDistance: 20,
      rng,
    });
    engine.setParticipants(PARTICIPANTS);
    engine.start();
    const outcome = engine.tick();
    expect(outcome?.order).toEqual(["b", "c", "a"]);
    expect(outcome?.winnerId).toBe("b");
    // Only the winner acted before the halt; c and a kept distance 0.
    expect(engine.getState().distances.get("c")).toBe(0);
    expect(engine.getState().distances.get("a")).toBe(0);
    expect(engine.getState().phase).toBe("finished");
  });

  test("allows zero-distance steps without ending anything", () => {
    const rng = createScriptedRng([0.5, 0.5, 0.5, 0, 0, 0]);
    const engine = new RaceEngine({ trackLength: 10, maxStepDistance: 6, rng });
    engine.setParticipants(PARTICIPANTS);
    engine.start();
    const outcome = engine.tick();
    expect(outcome?.winnerId).toBeNull();
    expect(outcome?.steps.get("a")).toBe(0);
    expect(engine.getState().distances.get("a")).toBe(0);
    expect(engine.getState().phase).toBe("running");
  });
});

describe("stop-on-first-crosser", () => {
  test("halts immediately when any tortoise reaches the finish, no tie-breaks", () => {
    // Two tortoises would both cross this tick (huge rolls), but initiative
    // puts "b" first — b must win and nothing else may move afterward.
    const rng = createScriptedRng([0.7, 0.1, 0.4, 0.9, 0.95, 0.95]);
    const engine = new RaceEngine({ trackLength: 10, maxStepDistance: 20, rng });
    engine.setParticipants(PARTICIPANTS);
    engine.start();

    // Pre-load a and c near the line so their next roll would also cross.
    const state = engine.getState();
    (state.distances as Map<string, number>).set("a", 9.9);
    (state.distances as Map<string, number>).set("c", 9.9);

    const outcome = engine.tick();
    expect(outcome?.order[0]).toBe("b");
    expect(outcome?.winnerId).toBe("b");
    // Evaluation stopped right after b crossed: c and a did not act at all.
    expect(outcome?.steps.has("c")).toBe(false);
    expect(outcome?.steps.has("a")).toBe(false);
    expect(engine.getState().phase).toBe("finished");
    expect(engine.tick()).toBeNull(); // No ticks after the race is over.
  });

  test("later-initiative tortoise crossing does not preempt an earlier actor who also crosses", () => {
    // Roster rolls initiative in order a, b, c: a=0.9, b=0.5, c=0.1.
    // Acting order is c, b, a. Everyone sits at 9.9 with huge steps, so all
    // three *would* cross — but c acts first (lowest initiative) and wins.
    const rng = createScriptedRng([0.9, 0.5, 0.1, 0.95, 0.95, 0.95]);
    const engine = new RaceEngine({ trackLength: 10, maxStepDistance: 20, rng });
    engine.setParticipants(PARTICIPANTS);
    engine.start();
    const distances = engine.getState().distances as Map<string, number>;
    distances.set("a", 9.9);
    distances.set("b", 9.9);
    distances.set("c", 9.9);

    const outcome = engine.tick();
    expect(outcome?.winnerId).toBe("c");
    expect(outcome?.steps.size).toBe(1); // Only the first actor moved.
  });

  test("seeded race always terminates with exactly one finisher", () => {
    const engine = new RaceEngine({
      trackLength: 30,
      maxStepDistance: 6,
      rng: createSeededRng(1234),
    });
    engine.setParticipants(PARTICIPANTS);
    engine.start();
    let ticks = 0;
    while (engine.getState().phase === "running" && ticks < 10_000) {
      engine.tick();
      ticks += 1;
    }
    const state = engine.getState();
    expect(state.phase).toBe("finished");
    expect(state.winnerId).not.toBeNull();
    const finishers = [...state.distances.values()].filter((d) => d >= 30);
    expect(finishers.length).toBe(1);
    expect(state.distances.get(state.winnerId!)).toBeGreaterThanOrEqual(30);
  });
});