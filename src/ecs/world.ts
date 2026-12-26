import type {
  ArchetypeDefinition,
  AttachmentDefinition,
  ComponentColumns,
  ComponentDefinition,
  ComponentSchema,
  ComponentValue,
  Entity,
  NumericArray,
  ResourceDefinition,
  ScalarKind,
  SnapshotDefinitionRegistry,
  SpawnItem,
  TagDefinition,
} from "./definitions";
import { createDeterministicRandom, type DeterministicRandom } from "./random";

export const ENTITY_INDEX_BITS = 20;
export const MAX_ENTITY_INDEX = (1 << ENTITY_INDEX_BITS) - 1;
const ENTITY_INDEX_MASK = MAX_ENTITY_INDEX;
const MAX_GENERATION = (1 << (32 - ENTITY_INDEX_BITS)) - 1;
const DEFAULT_INITIAL_CAPACITY = 64;
const DEFAULT_CHANGE_HISTORY_TICKS = 256;

type ColumnSet = Record<string, NumericArray>;

interface Archetype {
  readonly key: string;
  readonly definitions: readonly ArchetypeDefinition[];
  readonly definitionSet: ReadonlySet<number>;
  readonly entities: Uint32Array;
  readonly columns: ReadonlyMap<number, ColumnSet>;
  length: number;
  capacity: number;
}

interface MutableArchetype extends Omit<Archetype, "entities" | "columns"> {
  entities: Uint32Array;
  columns: Map<number, ColumnSet>;
}

export interface QueryFilter {
  readonly all?: readonly ArchetypeDefinition[];
  readonly any?: readonly ArchetypeDefinition[];
  readonly none?: readonly ArchetypeDefinition[];
}

export interface QueryChunk {
  readonly entities: Uint32Array;
  readonly length: number;
  column<C extends ComponentDefinition>(
    definition: C,
  ): ComponentColumns<C["schema"]>;
}

export interface Query {
  chunks(): readonly QueryChunk[];
}

export interface ComponentChange {
  readonly entity: Entity;
  readonly component: ArchetypeDefinition;
}

export interface ChangeSet {
  readonly tick: number;
  readonly spawned: readonly Entity[];
  readonly despawned: readonly Entity[];
  readonly added: readonly ComponentChange[];
  readonly removed: readonly ComponentChange[];
  readonly changed: readonly ComponentChange[];
}

export type ChangeHistoryResult =
  | { readonly requiresKeyframe: true; readonly oldestAvailableTick: number }
  | {
      readonly requiresKeyframe: false;
      readonly changes: readonly ChangeSet[];
    };

interface MutableChangeSet {
  readonly tick: number;
  readonly spawned: Map<number, Entity>;
  readonly despawned: Map<number, Entity>;
  readonly added: Map<string, ComponentChange>;
  readonly removed: Map<string, ComponentChange>;
  readonly changed: Map<string, ComponentChange>;
}

interface ArchetypeSnapshot {
  readonly definitions: readonly ArchetypeDefinition[];
  readonly entities: Uint32Array;
  readonly columns: ReadonlyMap<number, ColumnSet>;
}

interface AttachmentSnapshot {
  readonly definition: AttachmentDefinition<unknown>;
  readonly values: readonly (readonly [Entity, unknown])[];
}

interface ResourceSnapshot {
  readonly definition: ResourceDefinition<unknown>;
  readonly value: unknown;
}

export interface WorldSnapshot {
  readonly tick: number;
  readonly schemaFingerprint: string;
  readonly randomState: readonly [number, number, number, number];
  /** @internal Snapshot representation; consumers should treat snapshots as opaque. */
  readonly state: {
    readonly generations: Uint16Array;
    readonly entityStates: Uint8Array;
    readonly freeIndices: readonly number[];
    readonly nextIndex: number;
    readonly archetypes: readonly ArchetypeSnapshot[];
    readonly attachments: readonly AttachmentSnapshot[];
    readonly resources: readonly ResourceSnapshot[];
  };
}

export interface WorldOptions {
  readonly initialCapacity?: number;
  readonly maxEntities?: number;
  readonly seed?: number;
  readonly changeHistoryTicks?: number;
}

const entityIndex = (entity: Entity): number => entity & ENTITY_INDEX_MASK;
const entityGeneration = (entity: Entity): number =>
  entity >>> ENTITY_INDEX_BITS;
const makeEntity = (index: number, generation: number): Entity =>
  (((generation << ENTITY_INDEX_BITS) | index) >>> 0) as Entity;

const arrayConstructor = (
  kind: ScalarKind,
): new (length: number) => NumericArray => {
  switch (kind) {
    case "i8":
      return Int8Array;
    case "u8":
    case "boolean":
      return Uint8Array;
    case "i16":
      return Int16Array;
    case "u16":
      return Uint16Array;
    case "i32":
      return Int32Array;
    case "u32":
    case "entity":
      return Uint32Array;
    case "f32":
      return Float32Array;
    case "f64":
      return Float64Array;
  }
};

const copyArray = <T extends NumericArray>(
  array: T,
  length = array.length,
): T => {
  const Constructor = array.constructor as new (length: number) => T;
  const result = new Constructor(length);
  result.set(array.subarray(0, length) as T);
  return result;
};

const growArray = <T extends NumericArray>(array: T, capacity: number): T => {
  const result = copyArray(array, capacity);
  return result;
};

const definitionKey = (definitions: readonly ArchetypeDefinition[]): string =>
  definitions
    .map((definition) => definition.ordinal)
    .sort((a, b) => a - b)
    .join(",");

const changeKey = (entity: Entity, definition: ArchetypeDefinition): string =>
  `${entity}:${definition.ordinal}`;

const valueForStorage = (kind: ScalarKind, value: number | boolean): number => {
  if (kind === "boolean") return value ? 1 : 0;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expected a finite number for '${kind}'.`);
  }
  return value;
};

const schemaSignature = (definition: ArchetypeDefinition): string => {
  if (definition.kind === "tag") return `${definition.key}:tag`;
  return `${definition.key}:${Object.entries(definition.schema)
    .map(([field, kind]) => `${field}=${kind}`)
    .sort()
    .join(",")}`;
};

const validateUniqueDefinitions = (
  definitions: readonly ArchetypeDefinition[],
): void => {
  const ordinals = new Set<number>();
  for (const definition of definitions) {
    if (ordinals.has(definition.ordinal)) {
      throw new Error(`Duplicate component '${definition.key}'.`);
    }
    ordinals.add(definition.ordinal);
  }
};

export class World {
  readonly random: DeterministicRandom;
  tick = 0;

  private readonly maxEntities: number;
  private readonly changeHistoryTicks: number;
  private generations: Uint16Array;
  private entityStates: Uint8Array;
  private rows: Uint32Array;
  private archetypeLocations: Array<MutableArchetype | undefined>;
  private readonly freeIndices: number[] = [];
  private nextIndex = 1;
  private executing = false;
  private mutationTickOverride: number | undefined;

  private readonly definitionsByKey = new Map<string, ArchetypeDefinition>();
  private readonly archetypes = new Map<string, MutableArchetype>();
  private archetypeVersion = 0;
  private readonly attachmentStores = new Map<
    AttachmentDefinition<unknown>,
    Map<Entity, unknown>
  >();
  private readonly attachmentKeys = new Map<
    string,
    AttachmentDefinition<unknown>
  >();
  private readonly resources = new Map<ResourceDefinition<unknown>, unknown>();
  private readonly resourceKeys = new Map<
    string,
    ResourceDefinition<unknown>
  >();
  private readonly changeJournal = new Map<number, MutableChangeSet>();
  private journalBaseTick = 0;

  constructor(options: WorldOptions = {}) {
    const maxEntities = options.maxEntities ?? MAX_ENTITY_INDEX;
    const initialCapacity = options.initialCapacity ?? DEFAULT_INITIAL_CAPACITY;
    if (
      !Number.isInteger(maxEntities) ||
      maxEntities < 1 ||
      maxEntities > MAX_ENTITY_INDEX
    ) {
      throw new Error(`maxEntities must be between 1 and ${MAX_ENTITY_INDEX}.`);
    }
    if (!Number.isInteger(initialCapacity) || initialCapacity < 1) {
      throw new Error("initialCapacity must be a positive integer.");
    }
    this.maxEntities = maxEntities;
    this.changeHistoryTicks =
      options.changeHistoryTicks ?? DEFAULT_CHANGE_HISTORY_TICKS;
    if (
      !Number.isInteger(this.changeHistoryTicks) ||
      this.changeHistoryTicks < 1
    ) {
      throw new Error("changeHistoryTicks must be a positive integer.");
    }
    const capacity = Math.min(initialCapacity + 1, maxEntities + 1);
    this.generations = new Uint16Array(capacity);
    this.entityStates = new Uint8Array(capacity);
    this.rows = new Uint32Array(capacity);
    this.archetypeLocations = new Array(capacity);
    this.random = createDeterministicRandom(options.seed ?? 0x61746c61);
    this.getOrCreateArchetype([]);
  }

  spawn(...items: readonly SpawnItem[]): Entity {
    this.assertIdle("spawn");
    const entity = this.reserveEntity();
    this.materializeReserved(entity, items);
    return entity;
  }

  despawn(entity: Entity): void {
    this.assertIdle("despawn");
    this.despawnNow(entity);
  }

  add<C extends ComponentDefinition>(
    entity: Entity,
    definition: C,
    value: ComponentValue<C["schema"]>,
  ): void;
  add(entity: Entity, definition: TagDefinition): void;
  add(
    entity: Entity,
    definition: ArchetypeDefinition,
    value?: ComponentValue<ComponentSchema>,
  ): void {
    this.assertIdle("add");
    this.addNow(entity, definition, value);
  }

  remove(entity: Entity, definition: ArchetypeDefinition): void {
    this.assertIdle("remove");
    this.removeNow(entity, definition);
  }

  has(entity: Entity, definition: ArchetypeDefinition): boolean {
    const location = this.locationOf(entity, false);
    return location?.archetype.definitionSet.has(definition.ordinal) ?? false;
  }

  isAlive(entity: Entity): boolean {
    const index = entityIndex(entity);
    return (
      index > 0 &&
      index < this.nextIndex &&
      this.entityStates[index] === 2 &&
      this.generations[index] === entityGeneration(entity)
    );
  }

  isPending(entity: Entity): boolean {
    const index = entityIndex(entity);
    return (
      index > 0 &&
      index < this.nextIndex &&
      this.entityStates[index] === 1 &&
      this.generations[index] === entityGeneration(entity)
    );
  }

  definitionsOf(entity: Entity): readonly ArchetypeDefinition[] {
    return this.locationOf(entity, true)!.archetype.definitions;
  }

  get<C extends ComponentDefinition>(
    entity: Entity,
    definition: C,
  ): ComponentValue<C["schema"]> {
    const { archetype, row } = this.requireComponent(entity, definition);
    const columns = archetype.columns.get(definition.ordinal);
    if (columns === undefined)
      throw new Error(`Missing columns for '${definition.key}'.`);
    const value: Record<string, number | boolean> = {};
    for (const [field, kind] of Object.entries(definition.schema)) {
      const column = columns[field];
      if (column === undefined)
        throw new Error(`Missing column '${definition.key}.${field}'.`);
      const stored = column[row] ?? 0;
      value[field] = kind === "boolean" ? stored !== 0 : stored;
    }
    return value as ComponentValue<C["schema"]>;
  }

  patch<C extends ComponentDefinition>(
    entity: Entity,
    definition: C,
    value: Partial<ComponentValue<C["schema"]>>,
  ): void {
    const { archetype, row } = this.requireComponent(entity, definition);
    const columns = archetype.columns.get(definition.ordinal);
    if (columns === undefined)
      throw new Error(`Missing columns for '${definition.key}'.`);
    for (const [field, fieldValue] of Object.entries(value)) {
      const kind = definition.schema[field];
      const column = columns[field];
      if (kind === undefined || column === undefined) {
        throw new Error(`Unknown field '${definition.key}.${field}'.`);
      }
      column[row] = valueForStorage(kind, fieldValue as number | boolean);
    }
    this.markChanged(entity, definition);
  }

  markChanged(entity: Entity, definition: ArchetypeDefinition): void {
    if (!this.has(entity, definition)) {
      throw new Error(`Entity ${entity} does not have '${definition.key}'.`);
    }
    const bucket = this.changeBucket(this.mutationTick());
    const key = changeKey(entity, definition);
    if (!bucket.added.has(key))
      bucket.changed.set(key, { entity, component: definition });
  }

  query(filter: QueryFilter): Query {
    const all = [...(filter.all ?? [])];
    const any = [...(filter.any ?? [])];
    const none = [...(filter.none ?? [])];
    validateUniqueDefinitions(all);
    for (const definition of [...all, ...any, ...none])
      this.registerDefinition(definition);
    let seenVersion = -1;
    let chunks: QueryChunk[] = [];
    const refresh = (): void => {
      if (seenVersion === this.archetypeVersion) return;
      chunks = [];
      for (const archetype of this.archetypes.values()) {
        const matchesAll = all.every((definition) =>
          archetype.definitionSet.has(definition.ordinal),
        );
        const matchesAny =
          any.length === 0 ||
          any.some((definition) =>
            archetype.definitionSet.has(definition.ordinal),
          );
        const matchesNone = none.every(
          (definition) => !archetype.definitionSet.has(definition.ordinal),
        );
        if (!matchesAll || !matchesAny || !matchesNone) continue;
        const chunk: QueryChunk = {
          get entities(): Uint32Array {
            return archetype.entities;
          },
          get length(): number {
            return archetype.length;
          },
          column: <C extends ComponentDefinition>(
            definition: C,
          ): ComponentColumns<C["schema"]> => {
            const columns = archetype.columns.get(definition.ordinal);
            if (columns === undefined) {
              throw new Error(
                `Query chunk does not contain '${definition.key}'.`,
              );
            }
            return columns as ComponentColumns<C["schema"]>;
          },
        };
        chunks.push(chunk);
      }
      seenVersion = this.archetypeVersion;
    };
    return {
      chunks: (): readonly QueryChunk[] => {
        refresh();
        return chunks;
      },
    };
  }

  setAttachment<T, S>(
    entity: Entity,
    definition: AttachmentDefinition<T, S>,
    value: T,
  ): void {
    this.assertAlive(entity);
    this.registerAttachment(definition);
    this.attachmentStore(definition).set(entity, value);
  }

  getAttachment<T, S>(
    entity: Entity,
    definition: AttachmentDefinition<T, S>,
  ): T | undefined {
    if (!this.isAlive(entity)) return undefined;
    return this.attachmentStore(definition).get(entity);
  }

  hasAttachment<T, S>(
    entity: Entity,
    definition: AttachmentDefinition<T, S>,
  ): boolean {
    return this.isAlive(entity) && this.attachmentStore(definition).has(entity);
  }

  deleteAttachment<T, S>(
    entity: Entity,
    definition: AttachmentDefinition<T, S>,
  ): boolean {
    return this.attachmentStore(definition).delete(entity);
  }

  *attachments<T, S>(
    definition: AttachmentDefinition<T, S>,
  ): IterableIterator<readonly [Entity, T]> {
    for (const entry of this.attachmentStore(definition)) yield entry;
  }

  setResource<T, S>(definition: ResourceDefinition<T, S>, value: T): void {
    this.registerResource(definition);
    this.resources.set(definition as ResourceDefinition<unknown>, value);
  }

  getResource<T, S>(definition: ResourceDefinition<T, S>): T {
    this.registerResource(definition);
    if (!this.resources.has(definition as ResourceDefinition<unknown>)) {
      throw new Error(`Resource '${definition.key}' has not been set.`);
    }
    return this.resources.get(definition as ResourceDefinition<unknown>) as T;
  }

  hasResource<T, S>(definition: ResourceDefinition<T, S>): boolean {
    this.registerResource(definition);
    return this.resources.has(definition as ResourceDefinition<unknown>);
  }

  deleteResource<T, S>(definition: ResourceDefinition<T, S>): boolean {
    return this.resources.delete(definition as ResourceDefinition<unknown>);
  }

  /** Registers the stable schema that must be present before restoring a snapshot. */
  registerSnapshotDefinitions(registry: SnapshotDefinitionRegistry): void {
    this.assertIdle("registerSnapshotDefinitions");
    for (const definition of registry.definitions)
      this.registerDefinition(definition);
    for (const definition of registry.attachments ?? []) {
      this.registerAttachment(
        definition as unknown as AttachmentDefinition<unknown>,
      );
    }
    for (const definition of registry.resources ?? []) {
      this.registerResource(
        definition as unknown as ResourceDefinition<unknown>,
      );
    }
  }

  captureSnapshot(): WorldSnapshot {
    if (this.executing)
      throw new Error(
        "Cannot capture a snapshot while a schedule is executing.",
      );
    const archetypes: ArchetypeSnapshot[] = [];
    for (const archetype of this.archetypes.values()) {
      if (archetype.length === 0) continue;
      const columns = new Map<number, ColumnSet>();
      for (const [ordinal, source] of archetype.columns) {
        const copied: ColumnSet = {};
        for (const [field, column] of Object.entries(source))
          copied[field] = copyArray(column, archetype.length);
        columns.set(ordinal, copied);
      }
      archetypes.push({
        definitions: archetype.definitions,
        entities: copyArray(archetype.entities, archetype.length),
        columns,
      });
    }
    const attachments: AttachmentSnapshot[] = [];
    for (const [definition, store] of this.attachmentStores) {
      if (definition.snapshot === undefined) continue;
      attachments.push({
        definition,
        values: [...store].map(
          ([entity, value]) =>
            [entity, definition.snapshot!.capture(value)] as const,
        ),
      });
    }
    const resources: ResourceSnapshot[] = [];
    for (const [definition, value] of this.resources) {
      if (definition.snapshot !== undefined) {
        resources.push({
          definition,
          value: definition.snapshot.capture(value),
        });
      }
    }
    return Object.freeze({
      tick: this.tick,
      schemaFingerprint: this.schemaFingerprint(),
      randomState: this.random.getState(),
      state: Object.freeze({
        generations: copyArray(this.generations, this.nextIndex),
        entityStates: copyArray(this.entityStates, this.nextIndex),
        freeIndices: Object.freeze([...this.freeIndices]),
        nextIndex: this.nextIndex,
        archetypes: Object.freeze(archetypes),
        attachments: Object.freeze(attachments),
        resources: Object.freeze(resources),
      }),
    });
  }

  restoreSnapshot(snapshot: WorldSnapshot): void {
    if (this.executing)
      throw new Error(
        "Cannot restore a snapshot while a schedule is executing.",
      );
    if (snapshot.schemaFingerprint !== this.schemaFingerprint()) {
      throw new Error("Snapshot schema does not match this world.");
    }
    const capacity = Math.max(snapshot.state.nextIndex, 2);
    this.generations = copyArray(snapshot.state.generations, capacity);
    this.entityStates = copyArray(snapshot.state.entityStates, capacity);
    this.rows = new Uint32Array(capacity);
    this.archetypeLocations = new Array(capacity);
    this.freeIndices.length = 0;
    this.freeIndices.push(...snapshot.state.freeIndices);
    this.nextIndex = snapshot.state.nextIndex;
    this.archetypes.clear();
    this.archetypeVersion++;
    this.getOrCreateArchetype([]);
    for (const saved of snapshot.state.archetypes) {
      const archetype = this.getOrCreateArchetype(
        saved.definitions,
        Math.max(saved.entities.length, 1),
      );
      archetype.length = saved.entities.length;
      archetype.entities.set(saved.entities);
      for (const [ordinal, source] of saved.columns) {
        const target = archetype.columns.get(ordinal);
        if (target === undefined)
          throw new Error("Snapshot is missing a registered component.");
        for (const [field, column] of Object.entries(source))
          target[field]?.set(column);
      }
      for (let row = 0; row < archetype.length; row++) {
        const entity = archetype.entities[row] as Entity;
        const index = entityIndex(entity);
        this.archetypeLocations[index] = archetype;
        this.rows[index] = row;
      }
    }
    for (const store of this.attachmentStores.values()) store.clear();
    for (const saved of snapshot.state.attachments) {
      const adapter = saved.definition.snapshot;
      if (adapter === undefined) continue;
      const store = this.attachmentStore(saved.definition);
      for (const [entity, value] of saved.values)
        store.set(entity, adapter.restore(value));
    }
    this.resources.clear();
    for (const saved of snapshot.state.resources) {
      const adapter = saved.definition.snapshot;
      if (adapter !== undefined)
        this.resources.set(saved.definition, adapter.restore(saved.value));
    }
    this.tick = snapshot.tick;
    this.random.setState(snapshot.randomState);
    this.changeJournal.clear();
    this.journalBaseTick = this.tick;
  }

  changesSince(exclusiveTick: number): ChangeHistoryResult {
    if (!Number.isInteger(exclusiveTick) || exclusiveTick < 0) {
      throw new Error("exclusiveTick must be a non-negative integer.");
    }
    if (exclusiveTick < this.journalBaseTick) {
      return {
        requiresKeyframe: true,
        oldestAvailableTick: this.journalBaseTick,
      };
    }
    const changes = [...this.changeJournal.values()]
      .filter((change) => change.tick > exclusiveTick)
      .sort((a, b) => a.tick - b.tick)
      .map((change): ChangeSet => ({
        tick: change.tick,
        spawned: [...change.spawned.values()],
        despawned: [...change.despawned.values()],
        added: [...change.added.values()],
        removed: [...change.removed.values()],
        changed: [...change.changed.values()],
      }));
    return { requiresKeyframe: false, changes };
  }

  pruneChanges(throughTick: number): void {
    if (
      !Number.isInteger(throughTick) ||
      throughTick < 0 ||
      throughTick > this.tick
    ) {
      throw new Error(
        "throughTick must be an existing non-negative world tick.",
      );
    }
    if (throughTick < this.journalBaseTick) return;
    for (const tick of this.changeJournal.keys()) {
      if (tick <= throughTick) this.changeJournal.delete(tick);
    }
    this.journalBaseTick = Math.max(this.journalBaseTick, throughTick);
  }

  /** @internal Used by schedules and entity command buffers. */
  beginExecution(): void {
    if (this.executing)
      throw new Error("A schedule is already executing this world.");
    this.executing = true;
    this.mutationTickOverride = this.tick + 1;
  }

  /** @internal Used by schedules and entity command buffers. */
  endExecution(completed: boolean): void {
    this.executing = false;
    this.mutationTickOverride = undefined;
    if (completed) {
      this.tick++;
      const automaticPruneThrough = this.tick - this.changeHistoryTicks;
      if (automaticPruneThrough >= this.journalBaseTick)
        this.pruneChanges(automaticPruneThrough);
    }
  }

  /** @internal Reserve an entity for a deferred spawn. */
  reserveEntity(): Entity {
    let index = this.freeIndices.pop();
    if (index === undefined) {
      index = this.nextIndex++;
      if (index > this.maxEntities) {
        this.nextIndex--;
        throw new Error(
          `Maximum entity capacity of ${this.maxEntities} reached.`,
        );
      }
      this.ensureEntityCapacity(index);
      if (this.generations[index] === 0) this.generations[index] = 1;
    }
    this.entityStates[index] = 1;
    return makeEntity(index, this.generations[index] ?? 1);
  }

  /** @internal Materialize a previously reserved entity. */
  materializeReserved(entity: Entity, items: readonly SpawnItem[]): void {
    if (!this.isPending(entity))
      throw new Error(`Entity ${entity} is not pending spawn.`);
    const definitions = items.map((item) =>
      Array.isArray(item) ? item[0] : item,
    ) as ArchetypeDefinition[];
    validateUniqueDefinitions(definitions);
    const archetype = this.getOrCreateArchetype(definitions);
    const row = this.appendEntity(archetype, entity);
    for (const item of items) {
      if (!Array.isArray(item)) continue;
      this.writeComponent(archetype, row, item[0], item[1]);
    }
    const index = entityIndex(entity);
    this.entityStates[index] = 2;
    this.archetypeLocations[index] = archetype;
    this.rows[index] = row;
    this.changeBucket(this.mutationTick()).spawned.set(entity, entity);
  }

  /** @internal Release a pending entity when a command buffer is abandoned. */
  releaseReserved(entity: Entity): void {
    if (!this.isPending(entity)) return;
    const index = entityIndex(entity);
    this.entityStates[index] = 0;
    this.freeIndices.push(index);
  }

  /** @internal Immediate operations used while flushing entity command buffers. */
  addNow(
    entity: Entity,
    definition: ArchetypeDefinition,
    value?: ComponentValue<ComponentSchema>,
  ): void {
    this.registerDefinition(definition);
    const sourceLocation = this.locationOf(entity, true)!;
    if (sourceLocation.archetype.definitionSet.has(definition.ordinal)) {
      throw new Error(`Entity ${entity} already has '${definition.key}'.`);
    }
    const definitions = [...sourceLocation.archetype.definitions, definition];
    const target = this.getOrCreateArchetype(definitions);
    const targetRow = this.moveEntity(entity, sourceLocation, target);
    if (definition.kind === "component") {
      this.writeComponent(target, targetRow, definition, value ?? {});
    }
    const change = { entity, component: definition };
    const bucket = this.changeBucket(this.mutationTick());
    const key = changeKey(entity, definition);
    if (bucket.removed.delete(key)) bucket.changed.set(key, change);
    else bucket.added.set(key, change);
  }

  /** @internal Immediate operations used while flushing entity command buffers. */
  removeNow(entity: Entity, definition: ArchetypeDefinition): void {
    const sourceLocation = this.locationOf(entity, true)!;
    if (!sourceLocation.archetype.definitionSet.has(definition.ordinal)) {
      throw new Error(`Entity ${entity} does not have '${definition.key}'.`);
    }
    const definitions = sourceLocation.archetype.definitions.filter(
      (candidate) => candidate !== definition,
    );
    const target = this.getOrCreateArchetype(definitions);
    this.moveEntity(entity, sourceLocation, target);
    const bucket = this.changeBucket(this.mutationTick());
    const key = changeKey(entity, definition);
    bucket.changed.delete(key);
    if (!bucket.added.delete(key))
      bucket.removed.set(key, { entity, component: definition });
  }

  /** @internal Immediate operations used while flushing entity command buffers. */
  despawnNow(entity: Entity): void {
    if (this.isPending(entity)) {
      this.releaseReserved(entity);
      return;
    }
    const location = this.locationOf(entity, true)!;
    this.removeRow(location.archetype, location.row);
    for (const store of this.attachmentStores.values()) store.delete(entity);
    const index = entityIndex(entity);
    this.archetypeLocations[index] = undefined;
    this.entityStates[index] = 0;
    const generation = this.generations[index] ?? 0;
    if (generation >= MAX_GENERATION) {
      this.entityStates[index] = 3;
    } else {
      this.generations[index] = generation + 1;
      this.freeIndices.push(index);
    }
    const bucket = this.changeBucket(this.mutationTick());
    if (bucket.spawned.delete(entity)) {
      this.deleteEntityChanges(bucket, entity);
    } else {
      bucket.despawned.set(entity, entity);
      this.deleteEntityChanges(bucket, entity, false);
    }
  }

  private assertIdle(operation: string): void {
    if (this.executing) {
      throw new Error(
        `Cannot call world.${operation} during schedule execution; use EntityCommandBuffer.`,
      );
    }
  }

  private ensureEntityCapacity(index: number): void {
    if (index < this.generations.length) return;
    const capacity = Math.min(
      Math.max(this.generations.length * 2, index + 1),
      this.maxEntities + 1,
    );
    this.generations = growArray(this.generations, capacity);
    this.entityStates = growArray(this.entityStates, capacity);
    this.rows = growArray(this.rows, capacity);
    this.archetypeLocations.length = capacity;
  }

  private registerDefinition(definition: ArchetypeDefinition): void {
    const existing = this.definitionsByKey.get(definition.key);
    if (existing !== undefined && existing !== definition) {
      throw new Error(
        `Definition key '${definition.key}' is already registered.`,
      );
    }
    this.definitionsByKey.set(definition.key, definition);
  }

  private registerAttachment<T, S>(
    definition: AttachmentDefinition<T, S>,
  ): void {
    const existing = this.attachmentKeys.get(definition.key);
    if (existing !== undefined && existing !== definition) {
      throw new Error(
        `Attachment key '${definition.key}' is already registered.`,
      );
    }
    this.attachmentKeys.set(
      definition.key,
      definition as AttachmentDefinition<unknown>,
    );
  }

  private registerResource<T, S>(definition: ResourceDefinition<T, S>): void {
    const existing = this.resourceKeys.get(definition.key);
    if (existing !== undefined && existing !== definition) {
      throw new Error(
        `Resource key '${definition.key}' is already registered.`,
      );
    }
    this.resourceKeys.set(
      definition.key,
      definition as ResourceDefinition<unknown>,
    );
  }

  private attachmentStore<T, S>(
    definition: AttachmentDefinition<T, S>,
  ): Map<Entity, T> {
    this.registerAttachment(definition);
    let store = this.attachmentStores.get(
      definition as AttachmentDefinition<unknown>,
    );
    if (store === undefined) {
      store = new Map();
      this.attachmentStores.set(
        definition as AttachmentDefinition<unknown>,
        store,
      );
    }
    return store as Map<Entity, T>;
  }

  private getOrCreateArchetype(
    unsortedDefinitions: readonly ArchetypeDefinition[],
    requestedCapacity = DEFAULT_INITIAL_CAPACITY,
  ): MutableArchetype {
    validateUniqueDefinitions(unsortedDefinitions);
    const definitions = [...unsortedDefinitions].sort(
      (a, b) => a.ordinal - b.ordinal,
    );
    for (const definition of definitions) this.registerDefinition(definition);
    const key = definitionKey(definitions);
    const existing = this.archetypes.get(key);
    if (existing !== undefined) return existing;
    const capacity = Math.min(Math.max(1, requestedCapacity), this.maxEntities);
    const columns = new Map<number, ColumnSet>();
    for (const definition of definitions) {
      if (definition.kind === "tag") continue;
      const set: ColumnSet = {};
      for (const [field, kind] of Object.entries(definition.schema)) {
        set[field] = new (arrayConstructor(kind))(capacity);
      }
      columns.set(definition.ordinal, set);
    }
    const archetype: MutableArchetype = {
      key,
      definitions,
      definitionSet: new Set(
        definitions.map((definition) => definition.ordinal),
      ),
      entities: new Uint32Array(capacity),
      columns,
      length: 0,
      capacity,
    };
    this.archetypes.set(key, archetype);
    this.archetypeVersion++;
    return archetype;
  }

  private ensureArchetypeCapacity(archetype: MutableArchetype): void {
    if (archetype.length < archetype.capacity) return;
    const capacity = Math.min(
      Math.max(archetype.capacity * 2, archetype.length + 1),
      this.maxEntities,
    );
    archetype.entities = growArray(archetype.entities, capacity);
    for (const columns of archetype.columns.values()) {
      for (const [field, column] of Object.entries(columns))
        columns[field] = growArray(column, capacity);
    }
    archetype.capacity = capacity;
  }

  private appendEntity(archetype: MutableArchetype, entity: Entity): number {
    this.ensureArchetypeCapacity(archetype);
    const row = archetype.length++;
    archetype.entities[row] = entity;
    return row;
  }

  private writeComponent(
    archetype: MutableArchetype,
    row: number,
    definition: ComponentDefinition,
    rawValue: ComponentValue<ComponentSchema>,
  ): void {
    const columns = archetype.columns.get(definition.ordinal);
    if (columns === undefined)
      throw new Error(`Missing columns for '${definition.key}'.`);
    for (const [field, kind] of Object.entries(definition.schema)) {
      const column = columns[field];
      if (column === undefined)
        throw new Error(`Missing column '${definition.key}.${field}'.`);
      const value = rawValue[field] ?? (kind === "boolean" ? false : 0);
      column[row] = valueForStorage(kind, value);
    }
    for (const field of Object.keys(rawValue)) {
      if (!(field in definition.schema))
        throw new Error(`Unknown field '${definition.key}.${field}'.`);
    }
  }

  private moveEntity(
    entity: Entity,
    sourceLocation: { archetype: MutableArchetype; row: number },
    target: MutableArchetype,
  ): number {
    const targetRow = this.appendEntity(target, entity);
    for (const definition of target.definitions) {
      if (
        definition.kind === "tag" ||
        !sourceLocation.archetype.definitionSet.has(definition.ordinal)
      )
        continue;
      const sourceColumns = sourceLocation.archetype.columns.get(
        definition.ordinal,
      )!;
      const targetColumns = target.columns.get(definition.ordinal)!;
      for (const field of Object.keys(definition.schema)) {
        targetColumns[field]![targetRow] =
          sourceColumns[field]![sourceLocation.row]!;
      }
    }
    this.removeRow(sourceLocation.archetype, sourceLocation.row);
    const index = entityIndex(entity);
    this.archetypeLocations[index] = target;
    this.rows[index] = targetRow;
    return targetRow;
  }

  private removeRow(archetype: MutableArchetype, row: number): void {
    const lastRow = archetype.length - 1;
    if (row !== lastRow) {
      const movedEntity = archetype.entities[lastRow] as Entity;
      archetype.entities[row] = movedEntity;
      for (const columns of archetype.columns.values()) {
        for (const column of Object.values(columns))
          column[row] = column[lastRow]!;
      }
      this.rows[entityIndex(movedEntity)] = row;
    }
    archetype.length--;
  }

  private locationOf(
    entity: Entity,
    required: boolean,
  ): { archetype: MutableArchetype; row: number } | undefined {
    if (!this.isAlive(entity)) {
      if (required) throw new Error(`Entity ${entity} is not alive.`);
      return undefined;
    }
    const index = entityIndex(entity);
    const archetype = this.archetypeLocations[index];
    if (archetype === undefined)
      throw new Error(`Entity ${entity} has no archetype.`);
    return { archetype, row: this.rows[index] ?? 0 };
  }

  private assertAlive(entity: Entity): void {
    this.locationOf(entity, true);
  }

  private requireComponent<C extends ComponentDefinition>(
    entity: Entity,
    definition: C,
  ): { archetype: MutableArchetype; row: number } {
    const location = this.locationOf(entity, true)!;
    if (!location.archetype.definitionSet.has(definition.ordinal)) {
      throw new Error(`Entity ${entity} does not have '${definition.key}'.`);
    }
    return location;
  }

  private mutationTick(): number {
    // Idle mutations are treated as inputs to the next completed simulation tick.
    return this.mutationTickOverride ?? this.tick + 1;
  }

  private changeBucket(tick: number): MutableChangeSet {
    let bucket = this.changeJournal.get(tick);
    if (bucket === undefined) {
      bucket = {
        tick,
        spawned: new Map(),
        despawned: new Map(),
        added: new Map(),
        removed: new Map(),
        changed: new Map(),
      };
      this.changeJournal.set(tick, bucket);
    }
    return bucket;
  }

  private deleteEntityChanges(
    bucket: MutableChangeSet,
    entity: Entity,
    deleteDespawn = true,
  ): void {
    const prefix = `${entity}:`;
    for (const map of [bucket.added, bucket.removed, bucket.changed]) {
      for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    }
    if (deleteDespawn) bucket.despawned.delete(entity);
  }

  private schemaFingerprint(): string {
    const components = [...this.definitionsByKey.values()]
      .map(schemaSignature)
      .sort();
    const attachments = [...this.attachmentKeys.values()]
      .filter((definition) => definition.snapshot !== undefined)
      .map((definition) => `attachment:${definition.key}`)
      .sort();
    const resources = [...this.resourceKeys.values()]
      .filter((definition) => definition.snapshot !== undefined)
      .map((definition) => `resource:${definition.key}`)
      .sort();
    return [...components, ...attachments, ...resources].join("|");
  }
}

export const createWorld = (options?: WorldOptions): World =>
  new World(options);
