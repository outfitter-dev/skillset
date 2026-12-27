import type { LintDraftFailure } from "./lint-draft";
import type { LintFactId, LintHeading, LintPhase, LintScope, LintUnit } from "./lint-facts";
import type { LintPackageExampleOutcome } from "./lint-package";
import type { LintPromiseOutcome } from "./lint-promise";

export const LINT_FACT_LIST_SCHEMA = "skillset.lint.facts@1";
export const LINT_VALIDATION_SCHEMA = "skillset.lint.validation@1";
export const LINT_FACT_BRIEF_SCHEMA = "skillset.lint.fact-brief@1";

/** What each fact means, in one sentence an author can check a rule against. Every fact has one. */
export const lintFactMeanings = {
  "eval/activationProbeCount": "Activation probes in workspace tests that expect this skill.",
  "eval/caseCount": "Cases in the skill's own eval declaration.",
  "plugin/discoveryCharacters": "Characters of description that one target loads up front for the plugin's skills that a model can invoke.",
  "plugin/skillCount": "Live skills the plugin declares. Drafts are not counted.",
  "rules/bodyCharacters": "Characters in the body of a rule file.",
  "rules/bodyLines": "Lines in the body of a rule file, blank ones included.",
  "rules/expandedScopeCount": "Directories that a wildcard scope matches. Zero means the rule governs nothing.",
  "rules/scope": "The directory a rule governs. Absent for a rule that covers the workspace.",
  "skill/bodyCharacters": "Characters in the skill's Markdown body. The rendered body has the text of its includes.",
  "skill/bodyLines": "Lines in the skill's Markdown body, blank ones included. The rendered body has the text of its includes.",
  "skill/description": "The skill's description, trimmed. Absent when there is none.",
  "skill/descriptionCharacters": "Characters in the skill's description. Absent, never zero, when there is none.",
  "skill/discoveryCharacters": "Characters of description that one target loads up front for one rendered skill. Absent when only a person can invoke the skill there.",
  "skill/fileCount": "Files in one rendered skill directory.",
  "skill/headings": "Headings of the skill's Markdown body, in order, each with its level, line, and text.",
  "skill/license": "The license. As authored, it is the one the skill's own frontmatter declares. As rendered, it is the one each copy carries.",
  "workspace/fileCount": "Files the workspace renders, each path counted once.",
  "workspace/pluginCount": "Plugins the workspace declares.",
  "workspace/sharedReaderCount": "Live units that read one shared file, directly or through another shared file. There is one value for each such file.",
  "workspace/skillCount": "Live skills in the workspace and its plugins. Drafts are not counted.",
} as const satisfies Record<LintFactId, string>;

/** How a condition treats a fact: a number to compare, a text to test, or the headings of a body. */
export type LintFactKind = "headings" | "number" | "text";

/** What one workspace has for a fact in one phase. A value that could not be read is never counted as observed. */
export interface LintFactPresence {
  /** Values that do not exist, such as the description of a skill without one. */
  readonly absent: number;
  /** Values that were read. */
  readonly observed: number;
  readonly phase: LintPhase;
  /** One value that was read, with the unit and the file it describes. Missing when none was. */
  readonly sample?: {
    /** The rendered file measured, when the fact describes one. */
    readonly artifact?: string;
    readonly owners: readonly string[];
    readonly sources: readonly string[];
    readonly value: number | string | readonly LintHeading[];
  };
  /** Values that could not be read. More than zero makes the listing incomplete. */
  readonly unavailable: number;
  /** Why the first of them could not be read. */
  readonly unavailableReason?: string;
}

/** One fact that a lint rule can read. */
export interface LintFactEntry {
  readonly id: LintFactId;
  readonly kind: LintFactKind;
  readonly meaning: string;
  /** The name after the subject, as a rule writes it. */
  readonly name: string;
  readonly phases: readonly LintPhase[];
  /**
   * The key that reads it in a package rule's condition. Missing when no
   * package rule can, because a package rule's subject is a skill, a plugin, or
   * the workspace.
   */
  readonly readAs?: "fact" | "heading" | "property";
  readonly subject: LintScope;
  readonly unit: LintUnit;
  /** What this workspace has for the fact, one entry for each phase. */
  readonly workspace: readonly LintFactPresence[];
}

/** Every fact a rule can read, with what one workspace has for each. */
export interface LintFactListing {
  readonly facts: readonly LintFactEntry[];
  /** Why the workspace could not be rendered, which leaves rendered values unread. */
  readonly renderFailure?: LintDraftFailure;
  readonly schema: typeof LINT_FACT_LIST_SCHEMA;
  /** `incomplete` when a value could not be read. The definitions are still whole. */
  readonly status: "complete" | "incomplete";
}

/** One problem in a draft, a package manifest, or a policy, with where it is when that is known. */
export interface LintValidationError {
  /** One-based, with `line`. */
  readonly column?: number;
  readonly file: string;
  /** One-based line of the setting named by `where`, or of the syntax error. */
  readonly line?: number;
  readonly message: string;
  /** The setting, such as `rules.acme/few-files.when.fact`. */
  readonly where?: string;
}

/** A fact that a rule names and Skillset does not measure. */
export interface LintMissingFact {
  readonly file: string;
  readonly kind: "count" | "text";
  readonly name: string;
  readonly ruleId: string;
  readonly subject: LintScope;
}

/**
 * A draft policy, a package manifest, or the workspace's own policy, read as
 * data and checked. Reading stops at the first problem in each file, so
 * `errors` has at most one entry for a file besides its wrong examples and
 * broken promises.
 */
export interface LintValidationReport {
  readonly errors: readonly LintValidationError[];
  /** Every example of every rule that could be read, with what the rule did with it. */
  readonly examples: readonly LintPackageExampleOutcome[];
  /** `policy` is the workspace's own policy, with everything it extends. */
  readonly kind: "draft" | "package" | "policy";
  /** Facts that a rule names and that do not exist. Ask for each with a brief. */
  readonly missingFacts: readonly LintMissingFact[];
  readonly path: string;
  /**
   * Every example that promises to satisfy a whole policy: under each preset of
   * a package, or its defaults when it has none, or under the workspace's
   * policy. Empty for a draft, which a trial judges with the policy it joins.
   */
  readonly promises: readonly LintPromiseOutcome[];
  /** The rules a draft or a policy sets, or the rules a package defines. Empty when the file can't be read. */
  readonly rules: readonly string[];
  readonly schema: typeof LINT_VALIDATION_SCHEMA;
  readonly status: "invalid" | "valid";
}

/** What an author asks for when no fact answers a rule. */
export interface LintFactBriefRequest {
  /** What the rule should catch, in the author's own words. */
  readonly intent: string;
  /** `count` for a number to compare, or `text` for a property to test. */
  readonly kind: "count" | "text";
  /** The name the author would give the fact, such as `codeBlockCount`. */
  readonly name: string;
  /** `skill`, `plugin`, or `workspace`. */
  readonly subject: string;
}

/**
 * A request for a fact that does not exist. It is text to send to the people
 * who maintain Skillset. It is never a rule, it installs nothing, and nothing
 * in it stands in for the missing fact.
 */
export interface LintFactBrief {
  /** What an issue must say before the fact can be added. Missing when the name is taken. */
  readonly evidence?: readonly string[];
  /** The fact by that name, when it exists. */
  readonly existing?: Omit<LintFactEntry, "workspace">;
  /**
   * Files to add to a workspace by hand. The package fails to load for one
   * reason alone, which is `expectedError`. Missing when the name is taken.
   */
  readonly fixture?: {
    /** The command that shows the error once the files are in place. */
    readonly command: string;
    /** When the request is met. */
    readonly doneWhen: string;
    readonly expectedError: string;
    readonly files: readonly { readonly path: string; readonly text: string }[];
  };
  readonly intent: string;
  /** What to do next. */
  readonly next: string;
  /** Why no fact answers the request, or which fact does. */
  readonly reason: string;
  readonly requested: { readonly kind: "count" | "text"; readonly name: string };
  readonly schema: typeof LINT_FACT_BRIEF_SCHEMA;
  /**
   * `exists` when a fact has that name and answers the kind of question asked.
   * `other-kind` when it has that name and can't: `reason` says what it does
   * answer, and `next` how to ask for another fact.
   */
  readonly status: "exists" | "missing" | "other-kind";
  readonly subject: LintScope;
  /** Every fact the subject has now, to check that none answers the intent. */
  readonly subjectFacts: readonly Omit<LintFactEntry, "workspace">[];
}
