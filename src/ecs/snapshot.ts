import type {
  ArchetypeDefinition,
  AttachmentDefinition,
  NumericArray,
  ResourceDefinition,
  ScalarKind,
  SnapshotAttachmentDefinition,
  SnapshotDefinitionRegistry,
  SnapshotResourceDefinition,
} from "./definitions";
import type { WorldSnapshot } from "./world";

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface PortableColumnV1 {
  readonly definitionKey: string;
  readonly fields: Readonly<Record<string, NumericArray>>;
}

export interface PortableArchetypeV1 {
  readonly definitionKeys: readonly string[];
  readonly entities: Uint32Array;
  readonly columns: readonly PortableColumnV1[];
}

export interface PortableWorldSnapshotV1 {
  readonly formatVersion: 1;
  readonly tick: number;
  readonly schemaFingerprint: string;
  readonly randomState: readonly [number, number, number, number];
  readonly generations: Uint16Array;
  readonly entityStates: Uint8Array;
  readonly freeIndices: readonly number[];
  readonly nextIndex: number;
  readonly archetypes: readonly PortableArchetypeV1[];
  readonly attachments: readonly {
    readonly definitionKey: string;
    readonly values: readonly (readonly [number, JsonValue])[];
  }[];
  readonly resources: readonly {
    readonly definitionKey: string;
    readonly value: JsonValue;
  }[];
}

interface EncodedNumericArray {
  readonly scalar: ScalarKind;
  readonly values: readonly number[];
}

interface EncodedPortableWorldSnapshotV1 {
  readonly formatVersion: 1;
  readonly tick: number;
  readonly schemaFingerprint: string;
  readonly randomState: readonly [number, number, number, number];
  readonly generations: readonly number[];
  readonly entityStates: readonly number[];
  readonly freeIndices: readonly number[];
  readonly nextIndex: number;
  readonly archetypes: readonly {
    readonly definitionKeys: readonly string[];
    readonly entities: readonly number[];
    readonly columns: readonly {
      readonly definitionKey: string;
      readonly fields: Readonly<Record<string, EncodedNumericArray>>;
    }[];
  }[];
  readonly attachments: PortableWorldSnapshotV1["attachments"];
  readonly resources: PortableWorldSnapshotV1["resources"];
}

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every(isJsonValue)
  );
};

const numericArrayFor = (
  kind: ScalarKind,
  values: readonly number[],
): NumericArray => {
  switch (kind) {
    case "i8":
      return Int8Array.from(values);
    case "u8":
    case "boolean":
      return Uint8Array.from(values);
    case "i16":
      return Int16Array.from(values);
    case "u16":
      return Uint16Array.from(values);
    case "i32":
      return Int32Array.from(values);
    case "u32":
    case "entity":
      return Uint32Array.from(values);
    case "f32":
      return Float32Array.from(values);
    case "f64":
      return Float64Array.from(values);
  }
};

const definitionsByKey = (
  registry: SnapshotDefinitionRegistry,
): Map<string, ArchetypeDefinition> =>
  new Map(
    registry.definitions.map((definition) => [definition.key, definition]),
  );

const attachmentsByKey = (
  registry: SnapshotDefinitionRegistry,
): Map<string, SnapshotAttachmentDefinition> =>
  new Map(
    (registry.attachments ?? []).map((definition) => [
      definition.key,
      definition,
    ]),
  );

const resourcesByKey = (
  registry: SnapshotDefinitionRegistry,
): Map<string, SnapshotResourceDefinition> =>
  new Map(
    (registry.resources ?? []).map((definition) => [
      definition.key,
      definition,
    ]),
  );

export const exportWorldSnapshot = (
  snapshot: WorldSnapshot,
): PortableWorldSnapshotV1 => ({
  formatVersion: 1,
  tick: snapshot.tick,
  schemaFingerprint: snapshot.schemaFingerprint,
  randomState: snapshot.randomState,
  generations: snapshot.state.generations,
  entityStates: snapshot.state.entityStates,
  freeIndices: snapshot.state.freeIndices,
  nextIndex: snapshot.state.nextIndex,
  archetypes: snapshot.state.archetypes.map((archetype) => ({
    definitionKeys: archetype.definitions.map((definition) => definition.key),
    entities: archetype.entities,
    columns: archetype.definitions.flatMap((definition) => {
      if (definition.kind === "tag") return [];
      const fields = archetype.columns.get(definition.ordinal);
      if (fields === undefined)
        throw new Error(`Snapshot is missing columns for '${definition.key}'.`);
      return [{ definitionKey: definition.key, fields }];
    }),
  })),
  attachments: snapshot.state.attachments.map((attachment) => ({
    definitionKey: attachment.definition.key,
    values: attachment.values.map(([entity, value]) => {
      if (!isJsonValue(value)) {
        throw new Error(
          `Attachment '${attachment.definition.key}' did not capture JSON-compatible data.`,
        );
      }
      return [entity, value] as const;
    }),
  })),
  resources: snapshot.state.resources.map((resource) => {
    if (!isJsonValue(resource.value)) {
      throw new Error(
        `Resource '${resource.definition.key}' did not capture JSON-compatible data.`,
      );
    }
    return { definitionKey: resource.definition.key, value: resource.value };
  }),
});

export const importWorldSnapshot = (
  portable: PortableWorldSnapshotV1,
  registry: SnapshotDefinitionRegistry,
): WorldSnapshot => {
  if (portable.formatVersion !== 1)
    throw new Error("Unsupported world snapshot format.");
  const definitions = definitionsByKey(registry);
  const attachments = attachmentsByKey(registry);
  const resources = resourcesByKey(registry);
  const resolveDefinition = (key: string): ArchetypeDefinition => {
    const definition = definitions.get(key);
    if (definition === undefined)
      throw new Error(`Unknown snapshot definition '${key}'.`);
    return definition;
  };
  return {
    tick: portable.tick,
    schemaFingerprint: portable.schemaFingerprint,
    randomState: portable.randomState,
    state: {
      generations: portable.generations,
      entityStates: portable.entityStates,
      freeIndices: portable.freeIndices,
      nextIndex: portable.nextIndex,
      archetypes: portable.archetypes.map((archetype) => {
        const resolved = archetype.definitionKeys.map(resolveDefinition);
        const byKey = new Map(
          archetype.columns.map((column) => [
            column.definitionKey,
            column.fields,
          ]),
        );
        return {
          definitions: resolved,
          entities: archetype.entities,
          columns: new Map(
            resolved.flatMap((definition) => {
              if (definition.kind === "tag") return [];
              const fields = byKey.get(definition.key);
              if (fields === undefined)
                throw new Error(
                  `Missing portable columns for '${definition.key}'.`,
                );
              return [[definition.ordinal, fields] as const];
            }),
          ),
        };
      }),
      attachments: portable.attachments.map((attachment) => {
        const definition = attachments.get(attachment.definitionKey);
        if (definition === undefined)
          throw new Error(
            `Unknown snapshot attachment '${attachment.definitionKey}'.`,
          );
        return {
          definition: definition as unknown as AttachmentDefinition<unknown>,
          values: attachment.values,
        };
      }),
      resources: portable.resources.map((resource) => {
        const definition = resources.get(resource.definitionKey);
        if (definition === undefined)
          throw new Error(
            `Unknown snapshot resource '${resource.definitionKey}'.`,
          );
        return {
          definition: definition as unknown as ResourceDefinition<unknown>,
          value: resource.value,
        };
      }),
    },
  };
};

export const encodePortableWorldSnapshot = (
  snapshot: PortableWorldSnapshotV1,
): Uint8Array<ArrayBuffer> => {
  const encoded: EncodedPortableWorldSnapshotV1 = {
    ...snapshot,
    generations: [...snapshot.generations],
    entityStates: [...snapshot.entityStates],
    archetypes: snapshot.archetypes.map((archetype) => ({
      definitionKeys: archetype.definitionKeys,
      entities: [...archetype.entities],
      columns: archetype.columns.map((column) => ({
        definitionKey: column.definitionKey,
        fields: Object.fromEntries(
          Object.entries(column.fields).map(([name, values]) => {
            const scalar = (() => {
              if (values instanceof Int8Array) return "i8";
              if (values instanceof Uint8Array) return "u8";
              if (values instanceof Int16Array) return "i16";
              if (values instanceof Uint16Array) return "u16";
              if (values instanceof Int32Array) return "i32";
              if (values instanceof Uint32Array) return "u32";
              if (values instanceof Float32Array) return "f32";
              return "f64";
            })() satisfies ScalarKind;
            return [name, { scalar, values: [...values] }];
          }),
        ),
      })),
    })),
  };
  return new TextEncoder().encode(JSON.stringify(encoded));
};

export const decodePortableWorldSnapshot = (
  bytes: Uint8Array,
): PortableWorldSnapshotV1 => {
  const value = JSON.parse(
    new TextDecoder().decode(bytes),
  ) as EncodedPortableWorldSnapshotV1;
  if (
    value.formatVersion !== 1 ||
    !Number.isSafeInteger(value.tick) ||
    typeof value.schemaFingerprint !== "string"
  ) {
    throw new Error("Invalid portable world snapshot.");
  }
  return {
    ...value,
    generations: Uint16Array.from(value.generations),
    entityStates: Uint8Array.from(value.entityStates),
    archetypes: value.archetypes.map((archetype) => ({
      definitionKeys: archetype.definitionKeys,
      entities: Uint32Array.from(archetype.entities),
      columns: archetype.columns.map((column) => ({
        definitionKey: column.definitionKey,
        fields: Object.fromEntries(
          Object.entries(column.fields).map(([name, field]) => [
            name,
            numericArrayFor(field.scalar, field.values),
          ]),
        ),
      })),
    })),
  };
};

export const portableSnapshotTransferables = (
  snapshot: PortableWorldSnapshotV1,
): ArrayBuffer[] => {
  const buffers = new Set<ArrayBuffer>();
  const add = (array: NumericArray): void => {
    buffers.add(array.buffer as ArrayBuffer);
  };
  add(snapshot.generations);
  add(snapshot.entityStates);
  for (const archetype of snapshot.archetypes) {
    add(archetype.entities);
    for (const column of archetype.columns)
      for (const field of Object.values(column.fields)) add(field);
  }
  return [...buffers];
};
