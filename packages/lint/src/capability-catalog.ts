import type { policyRules } from "@skillset/schema";

export type CapabilityRuleId = keyof typeof policyRules;

export interface CapabilityRule {
  /** Used when the policy sets no maximum. Without either, the rule is disabled. */
  readonly defaultMax?: number;
  readonly description: string;
  readonly remediation: string;
}

/**
 * Rules over lint facts. The default maximums are hypotheses chosen from
 * published authoring advice and our own workspaces, not measured limits.
 */
export const capabilityRules: Readonly<Record<CapabilityRuleId, CapabilityRule>> = {
  "eval/skill-coverage": {
    description: "Each live skill has an eval case or an activation probe.",
    remediation: "Add a case to the skill's evals, or an activation probe that expects the skill.",
  },
  "plugin/discovery-budget": {
    description: "Descriptions that one target loads up front for a plugin stay within a budget.",
    remediation: "Shorten the longest descriptions, or turn off implicit invocation for skills people call by name.",
  },
  "plugin/skill-count": {
    defaultMax: 30,
    description: "A plugin stays small enough to choose from.",
    remediation: "Split the plugin, or merge skills that overlap.",
  },
  "skill/body-characters": {
    defaultMax: 10_000,
    description: "A skill body, with its shared text expanded, stays small enough to load whole.",
    remediation: "Move detail into files under references/ and link them, or link shared text instead of including it.",
  },
  "skill/body-lines": {
    defaultMax: 500,
    description: "A skill body stays short enough to load whole.",
    remediation: "Move detail into files under references/ and link them.",
  },
  "skill/description-budget": {
    defaultMax: 500,
    description: "A skill description stays short enough to load for every task.",
    remediation: "Keep what the skill does and when to use it, and move the rest into the body.",
  },
  "skill/duplicate-description": {
    description: "No two skills in one plugin, or two standalone skills, offer a target the same description.",
    remediation: "Say in each description what tells the skills apart, or merge them.",
  },
  "workspace/plugin-count": {
    description: "A workspace stays within a chosen number of plugins.",
    remediation: "Merge plugins that ship together, or move some to another workspace.",
  },
};
