export type Entity = number;

export type ScalarKind =
  | "i8"
  | "u8"
  | "i16"
  | "u16"
  | "i32"
  | "u32"
  | "f32"
  | "f64"
  | "boolean"
  | "entity";

export type ComponentSchema = Readonly<Record<string, ScalarKind>>;

export type ScalarValue<K extends ScalarKind> = K extends "boolean"
  ? boolean
  : K extends "entity"
    ? Entity
    : number;

export type ComponentValue<S extends ComponentSchema> = {
  -readonly [K in keyof S]: ScalarValue<S[K]>;
};

export type NumericArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

export type ColumnFor<K extends ScalarKind> = K extends "i8"
  ? Int8Array
  : K extends "u8" | "boolean"
    ? Uint8Array
    : K extends "i16"
      ? Int16Array
      : K extends "u16"
        ? Uint16Array
        : K extends "i32"
          ? Int32Array
          : K extends "u32" | "entity"
            ? Uint32Array
            : K extends "f32"
              ? Float32Array
              : Float64Array;

export type ComponentColumns<S extends ComponentSchema> = {
  readonly [K in keyof S]: ColumnFor<S[K]>;
};

export interface ComponentDefinition<
  S extends ComponentSchema = ComponentSchema,
> {
  readonly kind: "component";
  readonly key: string;
  readonly schema: S;
  /** Internal process-local identity. Do not serialize this value. */
  readonly ordinal: number;
}

export interface TagDefinition {
  readonly kind: "tag";
  readonly key: string;
  /** Internal process-local identity. Do not serialize this value. */
  readonly ordinal: number;
}

export type ArchetypeDefinition = ComponentDefinition | TagDefinition;

export type ComponentInstance<
  C extends ComponentDefinition = ComponentDefinition,
> = readonly [C, ComponentValue<C["schema"]>];

export type SpawnItem = TagDefinition | ComponentInstance;

export interface SnapshotAdapter<T, S = unknown> {
  readonly capture: (value: T) => S;
  readonly restore: (snapshot: S) => T;
}

export interface AttachmentDefinition<T, S = unknown> {
  readonly kind: "attachment";
  readonly key: string;
  readonly snapshot?: SnapshotAdapter<T, S>;
}

export interface ResourceDefinition<T, S = unknown> {
  readonly kind: "resource";
  readonly key: string;
  readonly snapshot?: SnapshotAdapter<T, S>;
}

export interface SnapshotAttachmentDefinition {
  readonly kind: "attachment";
  readonly key: string;
  readonly snapshot?: unknown;
}

export interface SnapshotResourceDefinition {
  readonly kind: "resource";
  readonly key: string;
  readonly snapshot?: unknown;
}

/** Stable definitions required to restore a portable world snapshot. */
export interface SnapshotDefinitionRegistry {
  readonly definitions: readonly ArchetypeDefinition[];
  readonly attachments?: readonly SnapshotAttachmentDefinition[];
  readonly resources?: readonly SnapshotResourceDefinition[];
}

export const createSnapshotDefinitionRegistry = (
  registry: SnapshotDefinitionRegistry,
): SnapshotDefinitionRegistry => {
  const keys = new Set<string>();
  for (const definition of [
    ...registry.definitions,
    ...(registry.attachments ?? []),
    ...(registry.resources ?? []),
  ]) {
    if (keys.has(definition.key)) {
      throw new Error(`Duplicate snapshot definition key '${definition.key}'.`);
    }
    keys.add(definition.key);
  }
  return Object.freeze({
    definitions: Object.freeze([...registry.definitions]),
    attachments: Object.freeze([...(registry.attachments ?? [])]),
    resources: Object.freeze([...(registry.resources ?? [])]),
  });
};

let nextOrdinal = 1;

const assertKey = (key: string): void => {
  if (key.trim().length === 0) {
    throw new Error("Definition keys must not be empty.");
  }
};

export const defineComponent = <const S extends ComponentSchema>(options: {
  readonly key: string;
  readonly schema: S;
}): ComponentDefinition<S> => {
  assertKey(options.key);
  if (Object.keys(options.schema).length === 0) {
    throw new Error(
      `Component '${options.key}' has no fields; use defineTag instead.`,
    );
  }
  return Object.freeze({
    kind: "component" as const,
    key: options.key,
    schema: Object.freeze({ ...options.schema }) as S,
    ordinal: nextOrdinal++,
  });
};

export const defineTag = (options: { readonly key: string }): TagDefinition => {
  assertKey(options.key);
  return Object.freeze({
    kind: "tag" as const,
    key: options.key,
    ordinal: nextOrdinal++,
  });
};

export const defineAttachment = <T, S = unknown>(options: {
  readonly key: string;
  readonly snapshot?: SnapshotAdapter<T, S>;
}): AttachmentDefinition<T, S> => {
  assertKey(options.key);
  return Object.freeze({ kind: "attachment" as const, ...options });
};

export const defineResource = <T, S = unknown>(options: {
  readonly key: string;
  readonly snapshot?: SnapshotAdapter<T, S>;
}): ResourceDefinition<T, S> => {
  assertKey(options.key);
  return Object.freeze({ kind: "resource" as const, ...options });
};

export const component = <C extends ComponentDefinition>(
  definition: C,
  value: ComponentValue<C["schema"]>,
): ComponentInstance<C> => [definition, value];
