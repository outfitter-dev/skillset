import type { TARGET_NAMES } from "./contracts";

type TargetName = (typeof TARGET_NAMES)[number];

/** The level of the workspace that a lint fact describes. */
export type LintScope = "eval" | "plugin" | "rules" | "skill" | "workspace";

/** `source` is authored text; `rendered` is what the compiler writes. */
export type LintPhase = "rendered" | "source";

/**
 * `characters` are Unicode code points. `lines` counts every line of the text,
 * blank ones included; a trailing newline does not start another. `count` is a number
 * of things, `text` is a string value, and `headings` is a list of `LintHeading`.
 */
export type LintUnit = "characters" | "count" | "headings" | "lines" | "text";

/**
 * One heading of a Markdown body, as the Markdown parser reads it. Only a
 * heading of the document itself is listed: text in a code block, a quote or a
 * list item is never one.
 */
export interface LintHeading {
  /** 1 for `#` through 6 for `######`. */
  readonly level: number;
  /** One-based line in the file measured: the authored file, or the rendered one. */
  readonly line: number;
  /** The heading's text without its markup, trimmed. */
  readonly text: string;
}

export interface LintFactDefinition {
  readonly phases: readonly LintPhase[];
  readonly scope: LintScope;
  readonly unit: LintUnit;
}

/** The single list of facts that lint rules can read. */
export const lintFacts = {
  /** Activation probes in workspace tests that expect this skill. */
  "eval/activationProbeCount": { phases: ["source"], scope: "eval", unit: "count" },
  /** Cases in the skill's own eval declaration. */
  "eval/caseCount": { phases: ["source"], scope: "eval", unit: "count" },
  /** Descriptions one target loads for the plugin's implicitly invocable skills. */
  "plugin/discoveryCharacters": { phases: ["rendered"], scope: "plugin", unit: "characters" },
  /** Live skills the plugin declares; drafts are not included. */
  "plugin/skillCount": { phases: ["source"], scope: "plugin", unit: "count" },
  "rules/bodyCharacters": { phases: ["source", "rendered"], scope: "rules", unit: "characters" },
  "rules/bodyLines": { phases: ["source", "rendered"], scope: "rules", unit: "lines" },
  /** Directories a wildcard scope matches; zero means the rule governs nothing. */
  "rules/expandedScopeCount": { phases: ["source"], scope: "rules", unit: "count" },
  /** Directory the rule governs; absent for a rule that covers the workspace. */
  "rules/scope": { phases: ["source"], scope: "rules", unit: "text" },
  "skill/bodyCharacters": { phases: ["source", "rendered"], scope: "skill", unit: "characters" },
  "skill/bodyLines": { phases: ["source", "rendered"], scope: "skill", unit: "lines" },
  "skill/description": { phases: ["source", "rendered"], scope: "skill", unit: "text" },
  "skill/descriptionCharacters": { phases: ["source", "rendered"], scope: "skill", unit: "characters" },
  /**
   * Description one target loads up front for one rendered skill. Absent with an
   * artifact means only a person can invoke the skill there, so it costs nothing.
   */
  "skill/discoveryCharacters": { phases: ["rendered"], scope: "skill", unit: "characters" },
  /** Files in one rendered skill directory. */
  "skill/fileCount": { phases: ["rendered"], scope: "skill", unit: "count" },
  /** Headings of the body, in order. The rendered body has the text of its includes. */
  "skill/headings": { phases: ["source", "rendered"], scope: "skill", unit: "headings" },
  /**
   * `source` is the license the skill's own frontmatter declares, not one it inherits.
   * `rendered` is the one each copy carries; some targets drop or resolve it.
   */
  "skill/license": { phases: ["source", "rendered"], scope: "skill", unit: "text" },
  /** Files the workspace renders, each path counted once. */
  "workspace/fileCount": { phases: ["rendered"], scope: "workspace", unit: "count" },
  "workspace/pluginCount": { phases: ["source"], scope: "workspace", unit: "count" },
  /**
   * Live units that read one file through a reference, directly or through
   * another such file; drafts are not included. There is one value for each file
   * that a live unit references, and `sources` names the file. Absent when none does.
   */
  "workspace/sharedReaderCount": { phases: ["rendered"], scope: "workspace", unit: "count" },
  /** Live skills in the workspace and its plugins; drafts are not included. */
  "workspace/skillCount": { phases: ["source"], scope: "workspace", unit: "count" },
} as const satisfies Record<`${LintScope}/${string}`, LintFactDefinition>;

export type LintFactId = keyof typeof lintFacts;

type LintFactValue<Id extends LintFactId> =
  (typeof lintFacts)[Id]["unit"] extends "text" ? string
    : (typeof lintFacts)[Id]["unit"] extends "headings" ? readonly LintHeading[]
    : number;

/**
 * `absent` means the thing being measured does not exist. `unavailable` means
 * it could not be observed, which must never read as zero or as a pass.
 */
export type LintObservation<Value> =
  | { readonly state: "absent"; readonly reason: string }
  | { readonly state: "observed"; readonly value: Value }
  | { readonly state: "unavailable"; readonly reason: string };

/** Who reads a rendered file, in the shape `skillset.lock` records. */
export type LintConsumer =
  | { readonly phase: "baseline"; readonly standardProfile: string }
  | { readonly phase: "delta"; readonly target: TargetName };

/** One physical rendered file, listed once however many consumers read it. */
export interface LintArtifact {
  readonly consumers: readonly LintConsumer[];
  readonly path: string;
}

export type LintFact = {
  [Id in LintFactId]: {
    /** The rendered file measured, when the fact describes one. */
    readonly artifact?: LintArtifact;
    readonly id: Id;
    readonly observation: LintObservation<LintFactValue<Id>>;
    /** Unit ids. A composed `AGENTS.md` has one owner for each rule in it. */
    readonly owners: readonly string[];
    readonly phase: (typeof lintFacts)[Id]["phases"][number];
    /** Authored files the value comes from, relative to the workspace. */
    readonly sources: readonly string[];
    /** Set when the value belongs to one target rather than one file. */
    readonly target?: TargetName;
  };
}[LintFactId];

/** One authored thing that owns facts. A draft never shares a live unit's id. */
export interface LintUnitSource {
  readonly draft: boolean;
  readonly id: string;
  /** An `agent` is a project agent; an `island` is a file authored for one target. */
  readonly kind: "agent" | "island" | "plugin" | "rule" | "skill" | "workspace";
  readonly path: string;
  /** Owning plugin unit, for a skill or island inside a plugin. */
  readonly plugin?: string;
}

/** One shared file that a source unit reads, by the path the compiler took. */
export interface LintReferenceEdge {
  /**
   * Files from the owner's own file to the last entry, which holds the
   * reference. One entry means the owner's own files hold it.
   */
  readonly chain: readonly string[];
  /** Size of the file an `inline` reference expands, before its own references expand. */
  readonly characters?: number;
  /** `inline` expands text, `link` ships a linked file, `resource` is declared in frontmatter. */
  readonly kind: "inline" | "link" | "resource";
  /** Lines in the same file as `characters`. */
  readonly lines?: number;
  readonly owner: string;
  /**
   * One-based place of the token in the file that holds it. Missing for a
   * declared resource, and when repeats make the authored place ambiguous.
   */
  readonly position?: { readonly column: number; readonly line: number };
  /** The reference as authored, such as `plugin:note` or `shared:references/guide.md`. */
  readonly specifier: string;
  /** The file read, or why the reference resolves to none. */
  readonly to: { readonly path: string } | { readonly unresolved: string };
}

export interface LintFactSet {
  readonly facts: readonly LintFact[];
  /**
   * Every file reference met while rendering. A `parent.tree` listing depends on
   * a directory rather than a file, so it has no edge. When unavailable, `edges` holds only
   * those met before the compiler stopped, so it cannot prove a reader missing.
   */
  readonly references: {
    readonly edges: readonly LintReferenceEdge[];
    readonly unavailable?: string;
  };
  readonly units: readonly LintUnitSource[];
}

type CountFactId<Scope extends LintScope> = {
  [Id in LintFactId]: Id extends `${Scope}/${string}`
    ? (typeof lintFacts)[Id]["unit"] extends "headings" | "text"
      ? never
      : Id
    : never;
}[LintFactId];

/** Numeric facts by scope, keyed by the name after the scope prefix. */
export type CountFacts = {
  [Scope in LintScope]: {
    [Id in CountFactId<Scope> as Id extends `${Scope}/${infer Name}` ? Name : never]: number;
  };
};
