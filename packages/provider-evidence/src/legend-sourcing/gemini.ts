/**
 * Gemini CLI. The released `@google/gemini-cli-core` package ships the type
 * declarations for its hook system, so the hook events, what each one receives
 * and the values of its fixed fields are read from the release itself.
 *
 * An event with no `<Event>Input` interface, or a declaration this cannot read,
 * is an error, never an empty result.
 */
import {
  type DeclaredField,
  type Declarations,
  readDeclarations,
} from "./declarations";
import { sortFacts, type JsonValue, type SourcedFact } from "./snapshot";

const TYPES_SOURCE = "core-hook-types";
const EVENTS_ENUM = "HookEventName";
const COMMON_INPUT = "HookInput";

/** Enums whose values are choices a hook author or a hook payload can carry. */
const VALUE_SETS: Readonly<Record<string, string>> = {
  ConfigSource: "configSource",
  HookType: "handlerType",
  NotificationType: "notificationType",
  PreCompressTrigger: "preCompressTrigger",
  SessionEndReason: "sessionEndReason",
  SessionStartSource: "sessionStartSource",
};

const fact = (key: string, value: JsonValue): SourcedFact => ({
  key,
  source: TYPES_SOURCE,
  subject: "hooks",
  value,
});

const fieldsValue = (fields: readonly DeclaredField[]): JsonValue =>
  [...fields]
    .sort((left, right) => (left.name < right.name ? -1 : 1))
    .map(({ name, optional, type }) => ({ name, optional, type }));

const required = <Value>(value: Value | undefined, name: string): Value => {
  if (value === undefined) {
    throw new Error(`gemini hook types: ${name} is not declared`);
  }
  return value;
};

const eventFacts = (declared: Declarations, event: string): SourcedFact[] => {
  const input = required(
    declared.interfaces.get(`${event}Input`),
    `${event}Input`
  );
  if (!input.extends.includes(COMMON_INPUT)) {
    throw new Error(
      `gemini hook types: ${event}Input does not extend ${COMMON_INPUT}`
    );
  }
  const output = declared.interfaces.get(`${event}Output`);
  return [
    fact(`event.${event}`, { hasOwnOutput: output !== undefined }),
    fact(`payload.${event}`, fieldsValue(input.fields)),
  ];
};

/** `text` is `dist/src/hooks/types.d.ts` from the released package. */
export const extractGeminiHookFacts = (text: string): SourcedFact[] => {
  const declared = readDeclarations(text);
  const events = required(declared.enums.get(EVENTS_ENUM), EVENTS_ENUM);
  if (events.length === 0) {
    throw new Error("gemini hook types: no hook events are declared");
  }
  const common = required(declared.interfaces.get(COMMON_INPUT), COMMON_INPUT);
  const output = required(declared.interfaces.get("HookOutput"), "HookOutput");
  const decisions = required(
    declared.literalUnions.get("HookDecision"),
    "HookDecision"
  );
  const valueSets = Object.entries(VALUE_SETS).map(([name, key]) =>
    fact(`values.${key}`, [...required(declared.enums.get(name), name)])
  );
  return sortFacts([
    ...events.flatMap((event) => eventFacts(declared, event)),
    fact("payload.common", fieldsValue(common.fields)),
    fact("output.common", fieldsValue(output.fields)),
    fact("values.decision", [...decisions]),
    ...valueSets,
  ]);
};
