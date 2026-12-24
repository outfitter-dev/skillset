import { isSchemaRecord } from "./json";
import type { CountFacts } from "./lint-facts";

// A rule can only request counts available on its subject.
export type CountRule = {
  [K in keyof CountFacts]: {
    readonly subject: K;
    readonly fact: keyof CountFacts[K];
  };
}[keyof CountFacts];

export const countRules = {
  "plugin/discovery-budget": { fact: "discoveryCharacters", subject: "plugin" },
  "plugin/skill-count": { fact: "skillCount", subject: "plugin" },
  "skill/body-characters": { fact: "bodyCharacters", subject: "skill" },
  "skill/body-lines": { fact: "bodyLines", subject: "skill" },
  "skill/description-budget": { fact: "descriptionCharacters", subject: "skill" },
  "workspace/plugin-count": { fact: "pluginCount", subject: "workspace" },
} as const satisfies Record<string, CountRule>;

export interface LintPolicy<
  R extends Record<string, CountRule> = typeof countRules,
> {
  readonly version: 1;
  readonly preset: "standard" | "strict";
  readonly rules: Readonly<Partial<Record<keyof R, { readonly max: number }>>>;
}

// Tagged YAML collections such as !!omap have entries invisible to Object.keys.
const isPolicyRecord = (value: unknown): value is Record<string, unknown> =>
  isSchemaRecord(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/** Normalize both authoring formats before comparing or executing policy. */
export const parseLintPolicy = <R extends Record<string, CountRule>>(
  input: unknown,
  registry: R
): LintPolicy<R> => {
  if (
    !isPolicyRecord(input) ||
    input.version !== 1 ||
    Object.keys(input).some(
      (key) => !["version", "preset", "rules"].includes(key)
    )
  ) {
    throw new Error("Expected lint policy v1 with version, preset and rules");
  }
  const { preset, rules } = input;
  if (preset !== "standard" && preset !== "strict") {
    throw new Error("Unknown lint preset");
  }
  if (!isPolicyRecord(rules)) {
    throw new Error("Expected a lint rules mapping");
  }
  const budgets = Object.keys(rules)
    .toSorted()
    .map((id) => {
      if (!Object.hasOwn(registry, id)) {
        throw new Error(`Unknown lint rule: ${id}`);
      }
      const options = rules[id];
      if (
        !isPolicyRecord(options) ||
        Object.keys(options).length !== 1 ||
        typeof options.max !== "number" ||
        !Number.isSafeInteger(options.max) ||
        options.max < 0
      ) {
        throw new Error(`Expected a nonnegative integer max for ${id}`);
      }
      return [id, { max: options.max }] as const;
    });
  return {
    preset,
    rules: Object.fromEntries(budgets) as LintPolicy<R>["rules"],
    version: 1,
  };
};
