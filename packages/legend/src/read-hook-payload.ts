/**
 * Reads one provider hook payload against the hooks and payloads legends.
 *
 * The reader takes the legend data as an argument, so this module has no
 * imports and does no I/O. The published `@skillset/legend/hooks` entry binds
 * it to the legends shipped beside it.
 */

export type HookFieldFidelity =
  | "equivalent"
  | "partial"
  | "provider-only"
  | "unavailable"
  | "unknown";

export type HookFieldKind = "token" | "path" | "boolean" | "text";

/** The part of one payloads legend mapping the reader uses. */
export interface HookFieldMapping {
  readonly fidelity: HookFieldFidelity;
  readonly nativeFields: readonly string[];
  readonly events?:
    | { readonly only: readonly string[] }
    | { readonly except: readonly string[] };
  readonly reason?: string;
}

/** The part of the payloads legend the reader uses. */
export interface PayloadsLegendInput {
  readonly fields: Readonly<
    Record<
      string,
      | {
          readonly kind: HookFieldKind;
          readonly providers: Readonly<Record<string, HookFieldMapping>>;
        }
      | undefined
    >
  >;
}

/** The part of the hooks legend the reader uses. */
export interface HooksLegendInput {
  readonly events: Readonly<
    Record<
      string,
      | {
          readonly providers: Readonly<
            Record<string, { readonly nativeName?: string }>
          >;
        }
      | undefined
    >
  >;
}

export interface HookReaderLegends {
  readonly hooks: HooksLegendInput;
  readonly payloads: PayloadsLegendInput;
}

export interface ReadHookPayloadOptions {
  /**
   * Return `text` fields such as the prompt. Off by default, so a caller that
   * only wants identifiers never holds conversation content.
   */
  readonly content?: boolean;
}

/**
 * What the reader found for one legend field.
 *
 * - `read`: the native field was present, in scope and well formed.
 * - `absent`: the legend maps the field for this event, but the payload has no
 *   value for it.
 * - `invalid`: the native field was present but is not a value of the field's
 *   kind. The value is not returned.
 * - `outOfScope`: the legend says this event does not carry the field. A
 *   same-named key in the payload is not read, because it can mean something
 *   else there.
 * - `withheld`: a `text` field was present and `content` was not requested.
 * - `unavailable` / `unknown`: the legend has no native field for this
 *   provider, either because none exists or because none has been reviewed.
 */
export type HookFieldReading =
  | {
      readonly status: "read";
      readonly value: string | boolean;
      readonly nativeField: string;
      readonly fidelity: HookFieldFidelity;
    }
  | { readonly status: "absent"; readonly fidelity: HookFieldFidelity }
  | { readonly status: "invalid"; readonly nativeField: string }
  | { readonly status: "outOfScope"; readonly present: boolean }
  | { readonly status: "withheld"; readonly nativeField: string }
  | { readonly status: "unavailable" | "unknown"; readonly reason?: string };

export interface HookPayloadReading {
  readonly ok: true;
  readonly target: string;
  /** The provider's own event name, when the payload carries a valid one. */
  readonly nativeEvent?: string;
  /**
   * Legend events whose native name for this provider matches. Empty when the
   * hooks legend does not record the native event; more than one when the
   * provider uses one native event for several legend events.
   */
  readonly events: readonly string[];
  readonly fields: Readonly<Record<string, HookFieldReading>>;
}

export type HookPayloadResult =
  | HookPayloadReading
  | { readonly ok: false; readonly error: string };

const MAX_TOKEN = 256;
const MAX_PATH = 4096;
// Control characters, plus the two Unicode line separators.
const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

const hasControlCharacter = (value: string): boolean =>
  CONTROL_OR_LINE_BREAK.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const singleLine = (value: unknown, max: number): string | undefined =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !hasControlCharacter(value)
    ? value
    : undefined;

const valueOfKind = (
  kind: HookFieldKind,
  value: unknown
): string | boolean | undefined => {
  switch (kind) {
    case "token":
      return singleLine(value, MAX_TOKEN);
    case "path":
      return singleLine(value, MAX_PATH);
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "text":
      return typeof value === "string" ? value : undefined;
    default:
      return undefined;
  }
};

const inScope = (
  mapping: HookFieldMapping,
  nativeEvent: string | undefined
): boolean => {
  const { events } = mapping;
  if (events === undefined) {
    return true;
  }
  // Without an event name the scope cannot be checked, so nothing scoped is read.
  if (nativeEvent === undefined) {
    return false;
  }
  return "only" in events
    ? events.only.includes(nativeEvent)
    : !events.except.includes(nativeEvent);
};

/** The first native field with a value. `null` counts as no value. */
const presentField = (
  mapping: HookFieldMapping,
  payload: Record<string, unknown>
): string | undefined =>
  mapping.nativeFields.find(
    (name) =>
      Object.hasOwn(payload, name) &&
      payload[name] !== null &&
      payload[name] !== undefined
  );

const readField = (
  kind: HookFieldKind,
  mapping: HookFieldMapping | undefined,
  payload: Record<string, unknown>,
  nativeEvent: string | undefined,
  options: ReadHookPayloadOptions
): HookFieldReading => {
  if (mapping === undefined) {
    return { status: "unknown" };
  }
  if (mapping.nativeFields.length === 0) {
    const status = mapping.fidelity === "unavailable" ? "unavailable" : "unknown";
    return mapping.reason === undefined
      ? { status }
      : { reason: mapping.reason, status };
  }
  const nativeField = presentField(mapping, payload);
  if (!inScope(mapping, nativeEvent)) {
    return { present: nativeField !== undefined, status: "outOfScope" };
  }
  if (nativeField === undefined) {
    return { fidelity: mapping.fidelity, status: "absent" };
  }
  const value = valueOfKind(kind, payload[nativeField]);
  if (value === undefined) {
    return { nativeField, status: "invalid" };
  }
  if (kind === "text" && options.content !== true) {
    return { nativeField, status: "withheld" };
  }
  return { fidelity: mapping.fidelity, nativeField, status: "read", value };
};

const legendEvents = (
  hooks: HooksLegendInput,
  target: string,
  nativeEvent: string | undefined
): string[] => {
  if (nativeEvent === undefined) {
    return [];
  }
  return Object.entries(hooks.events)
    .filter(([, event]) => event?.providers[target]?.nativeName === nativeEvent)
    .map(([name]) => name)
    .sort();
};

/**
 * Read one hook payload, already parsed from the JSON the provider wrote to the
 * hook's stdin, into the legend's field names.
 *
 * Every legend field comes back with a status, so a caller can tell a field the
 * provider did not send from one the legend cannot map. The reader looks only at
 * the native fields the legend names for `target`: a near-miss key such as
 * `sessionId` or `conversation-id` is never read as the mapped field.
 */
export const readHookPayloadWith = (
  legends: HookReaderLegends,
  target: string,
  payload: unknown,
  options: ReadHookPayloadOptions = {}
): HookPayloadResult => {
  if (!isRecord(payload)) {
    return { error: "payload is not a JSON object", ok: false };
  }
  const entries = Object.entries(legends.payloads.fields).flatMap(
    ([id, field]) => (field === undefined ? [] : [[id, field] as const])
  );
  if (!entries.some(([, field]) => Object.hasOwn(field.providers, target))) {
    return { error: `unknown target: ${target}`, ok: false };
  }
  const eventMapping = legends.payloads.fields.eventName?.providers[target];
  const eventField =
    eventMapping === undefined ? undefined : presentField(eventMapping, payload);
  const nativeEvent =
    eventField === undefined
      ? undefined
      : singleLine(payload[eventField], MAX_TOKEN);
  const fields: Record<string, HookFieldReading> = {};
  for (const [id, field] of entries) {
    fields[id] = readField(
      field.kind,
      field.providers[target],
      payload,
      nativeEvent,
      options
    );
  }
  const events = legendEvents(legends.hooks, target, nativeEvent);
  return nativeEvent === undefined
    ? { events, fields, ok: true, target }
    : { events, fields, nativeEvent, ok: true, target };
};
