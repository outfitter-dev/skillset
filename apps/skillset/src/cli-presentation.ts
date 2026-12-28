import { CLI_COMMANDS, type CliCommand } from "./cli-commands";
import { CLI_FLAGS, CLI_ROUTE_FLAGS, type CliFlag } from "./cli-contract";

export const CLI_PRESENTATION_GROUPS = [
  "Author",
  "Build",
  "Inspect",
  "Changes",
  "Distribute",
  "Integrate",
] as const;

export type CliPresentationGroup = (typeof CLI_PRESENTATION_GROUPS)[number];
export type CliPublicRoute = keyof typeof CLI_ROUTE_FLAGS;

interface CliRoutePresentationSource {
  readonly commandSummary?: string;
  readonly examples?: readonly string[];
  /** Route-specific meanings for shared flags whose contract meaning does not fit. */
  readonly flagMeanings?: Partial<Record<CliFlag, string>>;
  readonly group: CliPresentationGroup;
  readonly summary: string;
  readonly synopses: readonly string[];
}

export interface CliRoutePresentation extends CliRoutePresentationSource {
  readonly command: CliCommand;
  readonly flags: readonly CliFlag[];
  readonly route: CliPublicRoute;
}

const PRESENTATION = {
  build: {
    group: "Build",
    summary: "Preview or write generated provider outputs.",
    synopses: [
      "build [--yes] [--updated|--all] [--isolated] [--only <skills|plugins|instructions>...] [--json] [--root <path>]",
      "build --repair [path...] [--discard-edits] [--yes]",
    ],
    examples: [
      "skillset build",
      "skillset build --yes",
      "skillset build --repair --yes",
    ],
  },
  "change add": {
    commandSummary: "Record and inspect source changes before release.",
    group: "Changes",
    summary: "Add a pending source change.",
    synopses: [
      "change add <source-unit>... --bump <bump> [--group <group>] [--reason <text>|--reason-file <path>|--reason -] [--since <ref>] [--json] [--root <path>]",
    ],
  },
  "change amend": {
    group: "Changes",
    summary: "Amend a pending change record.",
    synopses: [
      "change amend <@ref> [--ref <ref>] [--reason <text>|--reason-file <path>|--reason -] [--json] [--root <path>]",
    ],
  },
  "change check": {
    group: "Changes",
    summary: "Check source changes against the ledger.",
    synopses: [
      "change check [@ref|--ref <ref>] [--since <ref>] [--staged] [--json] [--root <path>]",
    ],
  },
  "change history": {
    group: "Changes",
    summary: "Show applied change history.",
    synopses: ["change history [@ref] [--ref <ref>] [--json] [--root <path>]"],
  },
  "change ignore": {
    group: "Changes",
    summary: "Record an intentional pending-change ignore.",
    synopses: ["change ignore <@ref> [--ref <ref>] [--yes] [--json] [--root <path>]"],
  },
  "change list": {
    group: "Changes",
    summary: "List pending changes.",
    synopses: ["change list [--group <group>] [--json] [--root <path>]"],
  },
  "change migrate": {
    group: "Changes",
    summary: "Migrate legacy change records.",
    synopses: ["change migrate [--yes] [--json] [--root <path>]"],
  },
  "change reason": {
    group: "Changes",
    summary: "Update a pending change reason.",
    synopses: [
      "change reason <@ref> [--ref <ref>] [--append] [--reason <text>|--reason-file <path>|--reason -] [--json] [--root <path>]",
    ],
  },
  "change refresh": {
    group: "Changes",
    summary: "Refresh stale or missing pending change evidence.",
    synopses: ["change refresh [@ref] [--ref <ref>] [--since <ref>] [--yes] [--json] [--root <path>]"],
  },
  "change show": {
    group: "Changes",
    summary: "Show one pending change.",
    synopses: ["change show <@ref> [--ref <ref>] [--json] [--root <path>]"],
  },
  "change split": {
    group: "Changes",
    summary: "Move some source units of a pending change into a new one.",
    synopses: ["change split <@ref> <source-unit>... [--ref <ref>] [--yes] [--json] [--root <path>]"],
  },
  "change status": {
    group: "Changes",
    summary: "Summarize pending source changes.",
    synopses: [
      "change status [--since <ref>] [--staged] [--json] [--root <path>]",
    ],
  },
  check: {
    group: "Build",
    summary: "Validate source, generated outputs, and CI readiness.",
    synopses: [
      "check [--write|--only <kind>... [--isolated]|--only lint [--since <ref>]|--ci [--fix] [--since <ref>] [--report <path>]|--reverse [--report <path>]] [--json] [--root <path>]",
    ],
    examples: ["skillset check", "skillset check --only outputs --isolated", "skillset check --only lint --since main", "skillset check --ci", "skillset check --reverse"],
    flagMeanings: {
      "--only": "Check only output kinds (skills, plugins, or instructions), outputs for all kinds, or lint for the lint report.",
      "--since": "Git ref that --ci and --only lint compare changes against.",
    },
  },
  dev: {
    group: "Build",
    summary: "Watch source and continuously preview or write changes.",
    synopses: ["dev [--write] [--jsonl] [--root <path>]"],
  },
  diff: {
    group: "Build",
    summary: "Show the generated-output plan without writing it.",
    synopses: [
      "diff [--updated|--all] [--isolated] [--only <skills|plugins|instructions>...] [--json] [--root <path>]",
    ],
  },
  draft: {
    examples: [
      "skillset draft .skillset/skills/demo",
      "skillset draft .skillset/plugins/tools/skills/demo --yes",
    ],
    group: "Author",
    summary: "Preview and atomically fork a shipped skill into its draft sibling.",
    synopses: ["draft <shipped-path> [--yes] [--json] [--root <path>]"],
  },
  "eval list": {
    commandSummary: "List, run, and inspect portable skill evals.",
    group: "Inspect",
    summary: "List portable skill eval cases and their resolved target matrix.",
    synopses: ["eval list [--json] [--root <path>]"],
  },
  "eval run": {
    group: "Inspect",
    summary: "Run declared eval cases through local provider adapters without grading.",
    synopses: ["eval run [--timeout-ms <ms>] [--json] [--root <path>]"],
  },
  "eval status": {
    group: "Inspect",
    summary: "Show retained eval run status.",
    synopses: ["eval status [run-id] [--json] [--root <path>]"],
  },
  "eval tail": {
    group: "Inspect",
    summary: "Tail retained eval run events.",
    synopses: ["eval tail [run-id] [--lines <count>] [--json] [--root <path>]"],
  },
  "distribute plan": {
    commandSummary: "Plan distribution-ready plugin artifacts.",
    group: "Distribute",
    summary: "Plan one plugin distribution.",
    synopses: ["distribute plan [name] [--json] [--root <path>]"],
  },
  explain: {
    group: "Inspect",
    summary: "Explain a path's ownership, provenance, lint findings, and readers.",
    examples: ["skillset explain .skillset/skills/demo/SKILL.md", "skillset explain .skillset/shared/tone.md --json"],
    synopses: ["explain <path> [--activation] [--json] [--only <skills|plugins|instructions>...] [--root <path>]"],
  },
  "hooks setup": {
    group: "Integrate",
    summary: "Preview or explicitly install/remove a local generated-edit guard.",
    synopses: ["hooks setup --target <claude|codex> --scope <local|project|user> [--policy <block|warn>] [--remove] [--yes] [--json] [--root <path>]"],
    flagMeanings: { "--scope": "Choose local or user for Claude, project or user for Codex; required.", "--root": "Repository root for local or project configuration." },
  },
  "hooks context": {
    commandSummary: "Print and run explicit hook integrations.",
    group: "Integrate",
    summary: "Normalize provider hook context.",
    synopses: [
      "hooks context --event <event> [--format env|json] [--context-fields <field,...>] [--root <path>]",
    ],
  },
  "hooks print": {
    group: "Integrate",
    summary: "Print hook runner or agent-runtime configuration.",
    synopses: [
      "hooks print --runner <lefthook|husky|pre-commit|git> [--pre-commit] [--pre-push]",
      "hooks print --target <claude|codex> --agent-runtime",
    ],
  },
  "hooks run": {
    group: "Integrate",
    summary: "Run an explicit normalized hook event.",
    synopses: [
      "hooks run pre-tool-use [--root <path>]",
      "hooks run <post-tool-use|session-start|stop> [--root <path>]",
    ],
  },
  import: {
    group: "Author",
    summary:
      "Import provider-native or Agent standards skills and plugins into source.",
    synopses: [
      "import <path> [--kind <skill|skills|plugin|plugins>] [--from <provider>] [--name <name>] [--json] [--root <path>]",
      "import <claude|codex|cursor|agents> [--json] [--root <path>]",
    ],
  },
  create: {
    group: "Author",
    summary: "Create a named Skillset repository.",
    synopses: [
      "create [name] [--root <parent-directory>] [--yes] [--targets claude,codex,cursor] [--include ci] [--json]",
    ],
    examples: ["skillset create", "skillset create team-loadout --yes"],
    flagMeanings: {
      "--root": "Select the parent directory for the new repository; defaults to cwd.",
    },
  },
  init: {
    group: "Author",
    summary: "Initialize Skillset in an existing directory.",
    synopses: [
      "init [directory] [--adopt <all|candidate-id>] [--yes] [--targets claude,codex,cursor] [--include ci] [--json] [--root <path>]",
    ],
    examples: ["skillset init", "skillset init ../existing-repo"],
  },
  list: {
    group: "Inspect",
    summary: "List authored units and their generated outputs.",
    synopses: ["list [--details] [--json] [--only <skills|plugins|instructions>...] [--root <path>]"],
  },
  lookup: {
    examples: [
      "skillset lookup",
      "skillset lookup workspace --field compile.targets --values",
      "skillset lookup hooks --events --compat codex",
      "skillset lookup capability skill-invocation --compat claude,codex",
      "skillset lookup capability developer_instructions --compat codex --json",
    ],
    group: "Inspect",
    summary: "Look up schema, provider facts, and scoped capability fidelity.",
    flagMeanings: {
      "--compat": "Compare selected providers. Capability fidelity describes the stated semantic scope against pinned evidence; changed or missing registry evidence yields unknown. Implementation changes require regression review. Destination support does not prove runtime activation or effectiveness.",
    },
    synopses: [
      "lookup capability [semantic-id-or-native-alias...] [--compat [claude|codex|cursor...]] [--json]",
      "lookup [subject] [aspect...] [--frontmatter] [--fields] [--field <path>] [--values] [--events] [--compat [claude|codex|cursor...]] [--examples] [--schema] [--json]",
    ],
  },
  "lookup features": {
    group: "Inspect",
    summary: "List compiler feature capabilities.",
    synopses: ["lookup features [feature-id] [--json]"],
  },
  "marketplace check": {
    commandSummary: "Check and update curated plugin marketplaces.",
    group: "Distribute",
    summary: "Check marketplace readiness and lock state.",
    synopses: ["marketplace check [name] [--json] [--root <path>]"],
  },
  "marketplace update": {
    examples: [
      "skillset marketplace update",
      "skillset marketplace update outfitter",
    ],
    group: "Distribute",
    summary: "Preview and confirm resolved marketplace artifacts.",
    synopses: ["marketplace update [name] [--yes] [--json] [--root <path>]"],
  },
  move: {
    examples: [
      "skillset move .skillset/skills/demo .skillset/plugins/tools/skills/demo",
      "skillset move .skillset/plugins/tools/skills/demo .skillset/skills/demo --yes",
    ],
    group: "Author",
    summary: "Preview and atomically move a skill between workspace and plugin collections.",
    synopses: ["move <from> <to> [--yes] [--json] [--root <path>]"],
  },
  new: {
    group: "Author",
    summary: "Create a new plugin, skill, project agent, rule, or hook in source.",
    examples: [
      "skillset new skill release-notes",
      "skillset new skill release-notes --preset support --yes",
      "skillset new rule testing --yes",
      "skillset new hook session-banner --event SessionStart --command \"echo ready\" --attach plugin:tools",
    ],
    flagMeanings: {
    },
    synopses: [
      "new [plugin|skill|agent|rule|hook] [name] [--id <id>] [--name <name>] [--in <container>] [--draft] [--preset <preset>] [--event <event>] [--command <command> | --script <path>] [--attach <source-unit>] [--provider <provider>] [--yes] [--json] [--root <path>]",
    ],
  },
  promote: {
    examples: [
      "skillset promote .skillset/skills/_drafts/demo",
      "skillset promote .skillset/plugins/tools/skills/_drafts/demo --yes",
    ],
    group: "Author",
    summary: "Preview and atomically promote a draft skill to its shipped sibling.",
    synopses: ["promote <draft-path> [--yes] [--json] [--root <path>]"],
  },
  reconcile: {
    examples: [
      "skillset reconcile",
      "skillset reconcile .claude/skills/demo/SKILL.md --use output",
    ],
    group: "Changes",
    summary: "Reconcile a managed source/output conflict.",
    synopses: [
      "reconcile [managed-path] [--use <source|output>] [--yes] [--json] [--root <path>]",
    ],
  },
  resolve: {
    group: "Changes",
    summary: "Repair and stage generated-output conflicts during a rebase or merge.",
    synopses: ["resolve [--yes] [--json] [--root <path>]"],
    examples: ["skillset resolve", "skillset resolve --yes"],
  },
  refactor: {
    examples: [
      "skillset refactor fold .skillset/skills/true-wheel .skillset/skills/tune-gears/references/true-wheel.md",
      "skillset refactor fold .skillset/skills/true-wheel .skillset/skills/tune-gears/references/true-wheel.md --reviewed sha256:<digest> --yes",
      "skillset refactor extract .skillset/skills/tune-gears/references/true-wheel.md .skillset/skills/true-wheel --description \"True a wobbling wheel.\"",
    ],
    flagMeanings: {
      "--reviewed": "Give the digest the preview printed. The plan is written only if the workspace still gives that digest.",
      "--yes": "Write the reviewed plan. Needs --reviewed.",
    },
    group: "Author",
    summary: "Plan and write a fold of a skill into a playbook, or its extract.",
    synopses: ["refactor <fold|extract> <from> <to> [--description <text>] [--reviewed <digest> --yes] [--json] [--root <path>]"],
  },
  rename: {
    group: "Author",
    summary: "Preview and atomically rename an authored source path.",
    synopses: ["rename <from> <to> [--yes] [--json] [--root <path>]"],
    examples: [
      "skillset rename .skillset/skills/old .skillset/skills/new",
      "skillset rename .skillset/skills/old .skillset/skills/new --yes",
    ],
  },
  "release amend": {
    commandSummary: "Audit, plan, apply, and amend releases.",
    group: "Changes",
    summary: "Amend applied release history.",
    synopses: [
      "release amend <@ref> [--ref <ref>] [--reason <text>|--reason-file <path>|--reason -] [--json] [--root <path>]",
    ],
  },
  "release apply": {
    group: "Changes",
    summary: "Apply a planned release.",
    synopses: ["release apply [<source-unit>...] [--yes] [--json] [--root <path>]"],
  },
  "release audit": {
    group: "Changes",
    summary: "Audit release and changelog state.",
    synopses: ["release audit [--json] [--root <path>]"],
  },
  "release plan": {
    group: "Changes",
    summary: "Plan versions and changelog updates.",
    synopses: ["release plan [<source-unit>...] [--json] [--root <path>]"],
  },
  "report show": {
    commandSummary: "Inspect immutable operational reports.",
    group: "Inspect",
    summary: "Show one validated report by ID or owned store path.",
    synopses: ["report show <id-or-path> [--json]"],
  },
  restore: {
    group: "Changes",
    summary: "Restore a recorded generated-output backup.",
    synopses: [
      "restore <backup-id> [--yes] [--json] [--root <path>]",
      "restore --list [--json] [--root <path>]",
    ],
  },
  status: {
    group: "Inspect",
    summary: "Inspect workspace readiness; completed observations exit zero even when output has diverged.",
    synopses: ["status [--activation] [--json] [--root <path>]"],
  },
  test: {
    group: "Inspect",
    summary: "Run declared or ad hoc provider runtime tests.",
    synopses: [
      "test [name] [--json] [--root <path>]",
      "test --target <claude|codex|cursor> [--prompt <text>|--prompt-file <path>] [--plugin <id>] [--name <name>] [--timeout-ms <ms>] [--claude-setting-sources <isolated|user|project|local>] [--background] [--json] [--root <path>]",
    ],
  },
  "test list": {
    group: "Inspect",
    summary: "List retained runtime test runs.",
    synopses: ["test list [--json] [--root <path>]"],
  },
  "test status": {
    group: "Inspect",
    summary: "Show runtime test progress and result state.",
    synopses: ["test status [run-id] [--json] [--root <path>]"],
  },
  "test tail": {
    group: "Inspect",
    summary: "Tail retained runtime test output.",
    synopses: ["test tail [run-id] [--lines <count>] [--json] [--root <path>]"],
  },
  trial: {
    examples: [
      "skillset trial drafts/tighter.yaml",
      "skillset trial drafts/tighter.yaml --adopt skill/description-budget",
      "skillset trial drafts/tighter.yaml --adopt skill/description-budget --reviewed sha256:<digest> --yes",
    ],
    flagMeanings: {
      "--adopt": "Select a rule of the draft to try or adopt; repeat for more. Without it, every rule the draft sets is tried.",
      "--yes": "Write the selected rules to the lint policy file. Needs --adopt and --reviewed.",
    },
    group: "Inspect",
    summary: "Preview what a draft lint policy changes, and adopt rules from it.",
    synopses: ["trial <draft-path> [--adopt <rule>]... [--reviewed <digest> --yes] [--json] [--root <path>]"],
  },
  "trial brief": {
    examples: ['skillset trial brief skill/codeBlockCount --kind count --reason "A skill should have at most three code blocks"'],
    flagMeanings: {
      "--kind": "Say what the fact would be: count for a number to compare, or text for a property to test.",
      "--reason": "Say what the rule should catch, in your own words. The brief repeats it word for word.",
    },
    group: "Inspect",
    summary: "Say what to ask for when a lint rule needs a fact that does not exist.",
    synopses: ["trial brief <subject>/<name> --kind <count|text> --reason <text> [--json]"],
  },
  "trial check": {
    examples: ["skillset trial check drafts/tighter.yaml", "skillset trial check lint/acme", "skillset trial check skillset.lint.yaml"],
    group: "Inspect",
    summary: "Check a draft, a lint package, or the lint policy, and locate each problem.",
    synopses: ["trial check <path> [--json] [--root <path>]"],
  },
  "trial facts": {
    group: "Inspect",
    summary: "List the facts a lint rule can read, with what this workspace has for each.",
    synopses: ["trial facts [--json] [--root <path>]"],
  },
  "trial fix": {
    examples: ["skillset trial fix fixes/shorter.patch", "skillset trial fix fixes/shorter.patch fixes/split.patch"],
    group: "Inspect",
    summary: "Try suggested fixes for lint findings in a disposable copy, and show what each one breaks.",
    synopses: ["trial fix <patch>... [--json] [--root <path>]"],
  },
  "trial replay": {
    examples: [
      "skillset trial replay drafts/tighter.yaml --at v1.0.0 --at main",
      "skillset trial replay drafts/tighter.yaml --fixture fixtures/large-plugin",
    ],
    flagMeanings: {
      "--at": "Judge the workspace at this Git revision, from the objects in this clone. Repeat it in the order to compare.",
      "--fixture": "Judge this directory of the workspace, which is a workspace itself. Repeat it for more.",
    },
    group: "Inspect",
    summary: "Judge earlier revisions and fixtures with a draft, and show what its limits would report there.",
    synopses: ["trial replay <draft-path> [--at <revision>]... [--fixture <path>]... [--json] [--root <path>]"],
  },
  "trial compare": {
    examples: ["skillset trial compare --at main", "skillset trial compare --at v1.0.0 --at v1.1.0 --json"],
    flagMeanings: {
      "--at": "A Git revision, from the objects in this clone. Give the earlier one first. The later one is HEAD when left out.",
    },
    group: "Inspect",
    summary: "Show whether the content or the lint policy made findings differ between two revisions.",
    synopses: ["trial compare --at <before> [--at <after>] [--json] [--root <path>]"],
  },
  "trial serve": {
    examples: ["skillset trial serve --root .", "skillset trial serve --root . --write"],
    flagMeanings: {
      "--root": "Select the one workspace the server reads. It is fixed when the server starts.",
      "--write": "Let a client adopt reviewed rules. Without it the server is read-only and has no tool that writes.",
    },
    group: "Inspect",
    summary: "Serve the rule authoring operations to a local MCP client over stdio.",
    synopses: ["trial serve [--write] [--root <path>]"],
  },
  update: {
    group: "Build",
    summary: "Update provider-format snapshots and generated outputs.",
    synopses: ["update [--yes] [--json] [--root <path>]"],
  },
} as const satisfies Record<CliPublicRoute, CliRoutePresentationSource>;

export const CLI_PRESENTATION_CATALOG: readonly CliRoutePresentation[] =
  Object.entries(PRESENTATION).map(([rawRoute, presentation]) => {
    const route = rawRoute as CliPublicRoute;
    const command = route.split(" ", 1)[0] as CliCommand;
    return {
      ...presentation,
      command,
      flags: CLI_ROUTE_FLAGS[route],
      route,
    };
  });

export function routePresentation(
  route: string
): CliRoutePresentation | undefined {
  return CLI_PRESENTATION_CATALOG.find((entry) => entry.route === route);
}

export function commandPresentations(
  command: CliCommand
): readonly CliRoutePresentation[] {
  return CLI_PRESENTATION_CATALOG.filter((entry) => entry.command === command);
}

export function commandPresentation(command: CliCommand): {
  readonly group: CliPresentationGroup;
  readonly summary: string;
} {
  const routes = commandPresentations(command);
  const first = routes[0];
  if (first === undefined) {
    throw new Error(`skillset: command ${command} has no presentation`);
  }
  return {
    group: first.group,
    summary: first.commandSummary ?? first.summary,
  };
}

export function allCommandPresentations(): readonly {
  readonly command: CliCommand;
  readonly group: CliPresentationGroup;
  readonly summary: string;
}[] {
  return CLI_COMMANDS.map((command) => ({
    command,
    ...commandPresentation(command),
  }));
}

export function flagPresentation(
  flag: CliFlag,
  route?: Pick<CliRoutePresentation, "flagMeanings">
): {
  readonly meaning: string;
  readonly syntax: string;
} {
  const contract = CLI_FLAGS[flag];
  const suffix =
    contract.value === "boolean"
      ? ""
      : contract.value === "optional-value"
        ? " [value...]"
        : contract.value === "repeatable-value"
          ? " <value>..."
          : " <value>";
  return {
    meaning: route?.flagMeanings?.[flag] ?? contract.meaning,
    syntax: `${flag}${suffix}`,
  };
}
