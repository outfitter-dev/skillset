/**
 * OpenCode. Plugins hook into OpenCode through the `Hooks` interface the
 * released `@opencode-ai/plugin` package declares, so the hook names and what
 * each one is handed are read from the release itself.
 *
 * A hook here is a function taking an `input` and an `output` the plugin may
 * change. Members of `Hooks` that are not such a function (`tool`, `auth`,
 * `event` and the like) are other extension points and are recorded as such.
 */
import {
  type DeclaredField,
  type DeclaredParameter,
  readDeclarations,
} from "./declarations";
import { sortFacts, type JsonValue, type SourcedFact } from "./snapshot";

const TYPES_SOURCE = "plugin-types";
const HOOKS_INTERFACE = "Hooks";

const fieldNames = (parameter: DeclaredParameter): JsonValue =>
  parameter.fields === undefined
    ? { type: parameter.type }
    : {
        fields: [...parameter.fields]
          .sort((left, right) => (left.name < right.name ? -1 : 1))
          .map(({ name, optional }) => ({ name, optional })),
      };

const isHook = (
  field: DeclaredField
): field is DeclaredField & {
  readonly parameters: readonly [DeclaredParameter, DeclaredParameter];
} =>
  field.parameters?.length === 2 &&
  field.parameters[0]?.name === "input" &&
  field.parameters[1]?.name === "output";

/** `text` is `dist/index.d.ts` from the released package. */
export const extractOpenCodeHookFacts = (text: string): SourcedFact[] => {
  const hooks = readDeclarations(text).interfaces.get(HOOKS_INTERFACE);
  if (hooks === undefined) {
    throw new Error(`opencode plugin types: ${HOOKS_INTERFACE} is not declared`);
  }
  const facts = hooks.fields.map((field): SourcedFact => {
    const base = { source: TYPES_SOURCE, subject: "hooks" };
    if (!isHook(field)) {
      return {
        ...base,
        key: `extension.${field.name}`,
        value: { function: field.parameters !== undefined },
      };
    }
    const [input, output] = field.parameters;
    return {
      ...base,
      key: `event.${field.name}`,
      value: {
        experimental: field.name.startsWith("experimental."),
        input: fieldNames(input),
        output: fieldNames(output),
      },
    };
  });
  if (!facts.some(({ key }) => key.startsWith("event."))) {
    throw new Error("opencode plugin types: no hooks were read");
  }
  return sortFacts(facts);
};
