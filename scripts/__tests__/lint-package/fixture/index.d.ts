import type manifest from "./skillset.lint-package.json";

type Rules = typeof manifest.rules;
type Severity = "error" | "off" | "warning";

/** Every rule this package defines, by the name a policy sets it under. */
export type RuleId = keyof Rules;

/** Every preset of this package that a policy can list under `extends`. */
export type PresetName = keyof typeof manifest.presets;

/** What a policy can set for each rule. A rule with a `max` has a limit. */
export type RuleSettings = {
  readonly [Id in RuleId]?:
    | Severity
    | (Rules[Id] extends { readonly max: number }
        ? { readonly max?: number; readonly severity?: Severity }
        : { readonly severity: Severity });
};

declare const data: typeof manifest;
export default data;
