import type {
  ArchetypeDefinition,
  ComponentDefinition,
  ComponentSchema,
  ComponentValue,
  Entity,
  SpawnItem,
  TagDefinition,
} from "./definitions";
import { World } from "./world";

type StructuralRecord =
  | {
      readonly kind: "spawn";
      readonly entity: Entity;
      readonly items: readonly SpawnItem[];
    }
  | { readonly kind: "despawn"; readonly entity: Entity }
  | {
      readonly kind: "add";
      readonly entity: Entity;
      readonly definition: ArchetypeDefinition;
      readonly value?: ComponentValue<ComponentSchema>;
    }
  | {
      readonly kind: "remove";
      readonly entity: Entity;
      readonly definition: ArchetypeDefinition;
    };

export interface EntityCommandBuffer {
  spawn(...items: readonly SpawnItem[]): Entity;
  despawn(entity: Entity): void;
  add<C extends ComponentDefinition>(
    entity: Entity,
    definition: C,
    value: ComponentValue<C["schema"]>,
  ): void;
  add(entity: Entity, definition: TagDefinition): void;
  remove(entity: Entity, definition: ArchetypeDefinition): void;
}

interface InternalEntityCommandBuffer extends EntityCommandBuffer {
  flush(): void;
  cancel(): void;
}

const createEntityCommandBuffer = (
  world: World,
): InternalEntityCommandBuffer => {
  const records: StructuralRecord[] = [];
  const reservations = new Set<Entity>();
  return {
    spawn: (...items): Entity => {
      const entity = world.reserveEntity();
      reservations.add(entity);
      records.push({ kind: "spawn", entity, items });
      return entity;
    },
    despawn: (entity): void => {
      records.push({ kind: "despawn", entity });
    },
    add: (
      entity: Entity,
      definition: ArchetypeDefinition,
      value?: ComponentValue<ComponentSchema>,
    ): void => {
      records.push({ kind: "add", entity, definition, value });
    },
    remove: (entity, definition): void => {
      records.push({ kind: "remove", entity, definition });
    },
    flush: (): void => {
      const despawned = new Set<Entity>();
      try {
        for (const record of records) {
          if (despawned.has(record.entity)) continue;
          switch (record.kind) {
            case "spawn":
              world.materializeReserved(record.entity, record.items);
              reservations.delete(record.entity);
              break;
            case "despawn":
              world.despawnNow(record.entity);
              reservations.delete(record.entity);
              despawned.add(record.entity);
              break;
            case "add":
              world.addNow(record.entity, record.definition, record.value);
              break;
            case "remove":
              world.removeNow(record.entity, record.definition);
              break;
          }
        }
      } finally {
        for (const entity of reservations) world.releaseReserved(entity);
        reservations.clear();
        records.length = 0;
      }
    },
    cancel: (): void => {
      for (const entity of reservations) world.releaseReserved(entity);
      reservations.clear();
      records.length = 0;
    },
  };
};

export interface SystemContext {
  readonly world: World;
  readonly entityCommands: EntityCommandBuffer;
  readonly deltaSeconds: number;
  readonly tick: number;
}

export interface SystemDefinition<Phase extends string = string> {
  readonly name: string;
  readonly phase: Phase;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly run: (context: SystemContext) => void;
}

export const defineSystem = <const Phase extends string>(
  definition: SystemDefinition<Phase>,
): SystemDefinition<Phase> => Object.freeze({ ...definition });

export interface Schedule {
  readonly phases: readonly string[];
  readonly systems: readonly SystemDefinition[];
  run(world: World, deltaSeconds: number): void;
}

export interface ScheduleOptions<Phase extends string> {
  readonly phases: readonly Phase[];
  readonly systems: readonly SystemDefinition<Phase>[];
}

const sortPhase = (
  systems: readonly SystemDefinition[],
): SystemDefinition[] => {
  const byName = new Map(systems.map((system) => [system.name, system]));
  const registrationIndex = new Map(
    systems.map((system, index) => [system.name, index]),
  );
  const outgoing = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const system of systems) {
    outgoing.set(system.name, new Set());
    indegree.set(system.name, 0);
  }
  const addEdge = (from: string, to: string): void => {
    if (!byName.has(from) || !byName.has(to)) {
      const missing = !byName.has(from) ? from : to;
      throw new Error(
        `System ordering references unknown or cross-phase system '${missing}'.`,
      );
    }
    const edges = outgoing.get(from)!;
    if (!edges.has(to)) {
      edges.add(to);
      indegree.set(to, (indegree.get(to) ?? 0) + 1);
    }
  };
  for (const system of systems) {
    for (const target of system.before ?? []) addEdge(system.name, target);
    for (const source of system.after ?? []) addEdge(source, system.name);
  }
  const ready = systems.filter((system) => indegree.get(system.name) === 0);
  const result: SystemDefinition[] = [];
  while (ready.length > 0) {
    ready.sort(
      (a, b) => registrationIndex.get(a.name)! - registrationIndex.get(b.name)!,
    );
    const system = ready.shift()!;
    result.push(system);
    for (const target of outgoing.get(system.name)!) {
      const next = indegree.get(target)! - 1;
      indegree.set(target, next);
      if (next === 0) ready.push(byName.get(target)!);
    }
  }
  if (result.length !== systems.length) {
    throw new Error("System ordering contains a dependency cycle.");
  }
  return result;
};

export const createSchedule = <const Phase extends string>(
  options: ScheduleOptions<Phase>,
): Schedule => {
  if (new Set(options.phases).size !== options.phases.length) {
    throw new Error("Schedule phase names must be unique.");
  }
  const phaseSet = new Set<string>(options.phases);
  const names = new Set<string>();
  for (const system of options.systems) {
    if (system.name.trim().length === 0)
      throw new Error("System names must not be empty.");
    if (names.has(system.name))
      throw new Error(`Duplicate system name '${system.name}'.`);
    if (!phaseSet.has(system.phase))
      throw new Error(`Unknown phase '${system.phase}'.`);
    names.add(system.name);
  }
  const orderedByPhase = new Map<string, readonly SystemDefinition[]>();
  for (const phase of options.phases) {
    orderedByPhase.set(
      phase,
      sortPhase(options.systems.filter((system) => system.phase === phase)),
    );
  }
  const ordered = options.phases.flatMap(
    (phase) => orderedByPhase.get(phase) ?? [],
  );
  return {
    phases: Object.freeze([...options.phases]),
    systems: Object.freeze(ordered),
    run: (world, deltaSeconds): void => {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
        throw new Error("deltaSeconds must be a finite, non-negative number.");
      }
      world.beginExecution();
      let completed = false;
      try {
        for (const phase of options.phases) {
          const commands = createEntityCommandBuffer(world);
          try {
            for (const system of orderedByPhase.get(phase) ?? []) {
              const result = system.run({
                world,
                entityCommands: commands,
                deltaSeconds,
                tick: world.tick + 1,
              });
              if (
                result !== undefined &&
                typeof (result as { then?: unknown }).then === "function"
              ) {
                throw new Error(
                  `System '${system.name}' returned a Promise; systems must be synchronous.`,
                );
              }
            }
            commands.flush();
          } catch (error) {
            commands.cancel();
            throw error;
          }
        }
        completed = true;
      } finally {
        world.endExecution(completed);
      }
    },
  };
};
