import { CLI_COMMANDS } from "./cli-commands";

export { CLI_COMMANDS };

export const CLI_ENVIRONMENT = {
  SKILLSET_GENERATED_EDIT_POLICY:
    "Choose block (default) or warn for verified generated-file edits through the explicit Claude or Codex pre-tool-use hook.",
  SKILLSET_HOOK_COMMAND:
    "Override the Skillset executable and optional arguments used by an explicitly installed hook integration. Quote executable paths that contain spaces; shell syntax and quoted shell expansions run through /bin/sh on POSIX and %ComSpec% on Windows.",
  SKILLSET_HOOK_EVENT:
    "Carry the normalized hook event into an explicit hook command.",
  SKILLSET_PROVIDER:
    "Carry the selected provider into an explicit hook command.",
  SKILLSET_SESSION_ID:
    "Carry the provider session id into an explicit hook command.",
  SKILLSET_TEST_CLAUDE_BIN:
    "Override the Claude executable for an explicit ad hoc or declared runtime test.",
  SKILLSET_TEST_CLAUDE_SETTING_SOURCES:
    "Set the default Claude setting-source isolation for an explicit runtime test.",
  SKILLSET_TEST_CODEX_BIN:
    "Override the Codex executable for an explicit ad hoc or declared runtime test.",
  SKILLSET_TEST_CURSOR_BIN:
    "Override the Cursor executable for an explicit ad hoc or declared runtime test.",
} as const;

type FlagFamily =
  | "context"
  | "input"
  | "mode"
  | "mutation"
  | "output"
  | "selection";

export interface CliFlagContract {
  readonly family: FlagFamily;
  readonly value: "boolean" | "optional-value" | "repeatable-value" | "value";
  readonly meaning: string;
}

export const CLI_FLAGS = {
  "--activation": {
    family: "output",
    meaning:
      "Inspect bounded provider activation evidence for status or explain.",
    value: "boolean",
  },
  "--adopt": {
    family: "mode",
    meaning: "Select what to adopt by stable id: detected adoption candidates, or all, for init; rules of a lint draft for trial.",
    value: "repeatable-value",
  },
  "--agent-runtime": {
    family: "mode",
    meaning: "Render provider agent-runtime hook guidance.",
    value: "boolean",
  },
  "--all": {
    family: "selection",
    meaning:
      "Select every configured generated output rather than updated output.",
    value: "boolean",
  },
  "--append": {
    family: "mutation",
    meaning: "Append to an existing pending change reason.",
    value: "boolean",
  },
  "--attach": {
    family: "selection",
    meaning: "Attach a new adaptive hook to an existing source-unit selector; without it, new hook writes a shared definition to the source root hooks/ folder.",
    value: "value",
  },
  "--at": {
    family: "selection",
    meaning: "Judge the workspace as it is at a Git revision, from the objects in this clone.",
    value: "repeatable-value",
  },
  "--background": {
    family: "mode",
    meaning: "Queue an ad hoc test and return after recording it.",
    value: "boolean",
  },
  "--bump": {
    family: "input",
    meaning: "Set the release impact of a change entry.",
    value: "value",
  },
  "--ci": {
    family: "mode",
    meaning: "Run check with strict non-interactive CI policy and reporting.",
    value: "boolean",
  },
  "--claude-setting-sources": {
    family: "input",
    meaning:
      "Select Claude-native setting sources for an explicit Claude ad hoc test.",
    value: "value",
  },
  "--compat": {
    family: "selection",
    meaning: "Filter lookup facts by one or more providers.",
    value: "optional-value",
  },
  "--command": {
    family: "input",
    meaning: "Set the command action for a new adaptive hook.",
    value: "value",
  },
  "--context-fields": {
    family: "selection",
    meaning: "Select normalized hook runtime context fields.",
    value: "value",
  },
  "--description": {
    family: "input",
    meaning: "Give the menu text of the skill that refactor extract creates.",
    value: "value",
  },
  "--details": {
    family: "output",
    meaning: "Show projection-level source and output paths.",
    value: "boolean",
  },
  "--draft": {
    family: "mode",
    meaning: "Create a new skill under the selected container's _drafts directory.",
    value: "boolean",
  },
  "--event": {
    family: "input",
    meaning: "Select a hook event; repeat where the route permits.",
    value: "repeatable-value",
  },
  "--events": {
    family: "selection",
    meaning: "Show lookup event facts.",
    value: "boolean",
  },
  "--examples": {
    family: "selection",
    meaning: "Show lookup examples.",
    value: "boolean",
  },
  "--field": {
    family: "selection",
    meaning: "Select one lookup field path.",
    value: "value",
  },
  "--fields": {
    family: "selection",
    meaning: "Show lookup field facts.",
    value: "boolean",
  },
  "--fix": {
    family: "mutation",
    meaning:
      "With check --ci, repair the ordinary drift allowed by local check --write.",
    value: "boolean",
  },
  "--fixture": {
    family: "selection",
    meaning: "Judge a directory of the workspace that is a workspace itself.",
    value: "repeatable-value",
  },
  "--format": {
    family: "output",
    meaning:
      "Select a protocol command encoding such as hook context env or json.",
    value: "value",
  },
  "--from": {
    family: "input",
    meaning: "Select the provider origin for local import.",
    value: "value",
  },
  "--frontmatter": {
    family: "selection",
    meaning: "Show lookup frontmatter facts.",
    value: "boolean",
  },
  "--group": {
    family: "selection",
    meaning: "Select or assign a change group.",
    value: "value",
  },
  "--help": {
    family: "output",
    meaning: "Print help for the selected command route.",
    value: "boolean",
  },
  "--id": {
    family: "input",
    meaning: "Set an explicit stable source-unit id.",
    value: "value",
  },
  "--in": {
    family: "selection",
    meaning: "Select the containing plugin for a new source unit.",
    value: "value",
  },
  "--include": {
    family: "selection",
    meaning: "Include an optional setup scaffold component; `ci` is the only component.",
    value: "repeatable-value",
  },
  "--discard-edits": {
    family: "mutation",
    meaning:
      "Overwrite hand-edited generated output during a repair instead of preserving it.",
    value: "boolean",
  },
  "--isolated": {
    family: "mode",
    meaning:
      "Use the isolated generated-output mirror instead of live output roots.",
    value: "boolean",
  },
  "--json": {
    family: "output",
    meaning: "Emit exactly one versioned finite JSON result document.",
    value: "boolean",
  },
  "--jsonl": {
    family: "output",
    meaning: "Emit a versioned newline-delimited event stream.",
    value: "boolean",
  },
  "--kind": {
    family: "selection",
    meaning: "Select the import source kind.",
    value: "value",
  },
  "--lines": {
    family: "selection",
    meaning: "Limit retained run output lines.",
    value: "value",
  },
  "--list": {
    family: "output",
    meaning: "List integrity-checked generated-output backups without restoring them.",
    value: "boolean",
  },
  "--name": {
    family: "input",
    meaning:
      "Set a route-specific human or stable name where the route permits it.",
    value: "value",
  },
  "--only": {
    family: "selection",
    meaning: "Select output kinds with skills, plugins, or instructions.",
    value: "repeatable-value",
  },
  "--plugin": {
    family: "selection",
    meaning: "Select plugins for an ad hoc test rendering.",
    value: "repeatable-value",
  },
  "--pre-commit": {
    family: "selection",
    meaning: "Select the pre-commit hook snippet.",
    value: "boolean",
  },
  "--pre-push": {
    family: "selection",
    meaning: "Select the pre-push hook snippet.",
    value: "boolean",
  },
  "--preset": {
    family: "input",
    meaning:
      "Apply a named skill preset: assets, evals, examples-file, minimal, reference-file, references, scripts, or support.",
    value: "repeatable-value",
  },
  "--prompt": {
    family: "input",
    meaning: "Provide an inline ad hoc test prompt.",
    value: "value",
  },
  "--prompt-file": {
    family: "input",
    meaning: "Provide a source-local ad hoc test prompt file.",
    value: "value",
  },
  "--provider": {
    family: "selection",
    meaning: "Constrain a new adaptive hook to a compatible provider.",
    value: "repeatable-value",
  },
  "--reason": {
    family: "input",
    meaning: "Provide change or release reason text, with '-' meaning stdin.",
    value: "value",
  },
  "--reason-file": {
    family: "input",
    meaning: "Read change or release reason text from a file.",
    value: "value",
  },
  "--ref": {
    family: "selection",
    meaning: "Select a change or release record by reference.",
    value: "value",
  },
  "--report": {
    family: "output",
    meaning:
      "Write an additional command-owned report artifact without changing source truth.",
    value: "value",
  },
  "--reverse": {
    family: "mode",
    meaning: "Show which source files the edits in generated output belong in, as patches, without writing anything.",
    value: "boolean",
  },
  "--reviewed": {
    family: "mutation",
    meaning: "Give the digest that a preview printed, so a write happens only if nothing reviewed has changed.",
    value: "value",
  },
  "--root": {
    family: "context",
    meaning:
      "Select the repository root; defaults to cwd or Git root according to the route.",
    value: "value",
  },
  "--runner": {
    family: "selection",
    meaning: "Select the hook runner syntax to print.",
    value: "value",
  },
  "--schema": {
    family: "selection",
    meaning: "Show lookup schema facts.",
    value: "boolean",
  },
  "--policy": { family: "mode", value: "value", meaning: "Select the default generated-edit hook policy." },
  "--remove": { family: "mode", value: "boolean", meaning: "Remove only the unchanged generated-edit hook recorded by setup." },
  "--scope": {
    family: "selection",
    meaning:
      "Select where hook configuration lands; never changes workspace roots.",
    value: "value",
  },
  "--script": {
    family: "input",
    meaning: "Set the script action for a new adaptive hook.",
    value: "value",
  },
  "--since": {
    family: "selection",
    meaning: "Select the Git baseline for change-aware checks or ledgers.",
    value: "value",
  },
  "--staged": {
    family: "selection",
    meaning: "Restrict a change check or status read to staged changes.",
    value: "boolean",
  },
  "--target": {
    family: "selection",
    meaning: "Select one provider target for a route.",
    value: "value",
  },
  "--targets": {
    family: "selection",
    meaning: "Select the initial provider set for the new workspace.",
    value: "value",
  },
  "--timeout-ms": {
    family: "mode",
    meaning: "Set the run timeout in milliseconds.",
    value: "value",
  },
  "--updated": {
    family: "selection",
    meaning:
      "Select only generated output affected by current source, the default build mode.",
    value: "boolean",
  },
  "--use": {
    family: "mode",
    meaning:
      "Select source or output as the authority for a reconciliation plan.",
    value: "value",
  },
  "--values": {
    family: "selection",
    meaning: "Show lookup finite-value facts.",
    value: "boolean",
  },
  "--version": {
    family: "output",
    meaning: "Print the Skillset product version.",
    value: "boolean",
  },
  "--write": {
    family: "mutation",
    meaning:
      "Enable deterministic ordinary output writes for a route whose default is continuous or comprehensive preview.",
    value: "boolean",
  },
  "--repair": {
    family: "mode",
    meaning:
      "Classify generated output against the lock and a fresh render, restoring missing output and refusing to discard hand edits. Names the managed output paths to repair, or repairs all of them.",
    value: "repeatable-value",
  },
  "--yes": {
    family: "mutation",
    meaning: "Confirm a fully specified plan-first mutation without prompting.",
    value: "boolean",
  },
} as const satisfies Readonly<Record<string, CliFlagContract>>;

export const CLI_ROUTE_FLAGS = {
  build: [
    "--all",
    "--discard-edits",
    "--isolated",
    "--json",
    "--repair",
    "--root",
    "--only",
    "--updated",
    "--yes",
  ],
  "change add": [
    "--bump",
    "--group",
    "--json",
    "--reason",
    "--reason-file",
    "--root",
    "--since",
  ],
  "change amend": ["--json", "--reason", "--reason-file", "--ref", "--root"],
  "change check": ["--json", "--ref", "--root", "--since", "--staged"],
  "change history": ["--json", "--ref", "--root"],
  "change ignore": ["--json", "--ref", "--root", "--yes"],
  "change list": ["--group", "--json", "--root"],
  "change migrate": ["--json", "--root", "--yes"],
  "change reason": [
    "--append",
    "--json",
    "--reason",
    "--reason-file",
    "--ref",
    "--root",
  ],
  "change refresh": ["--json", "--ref", "--root", "--since", "--yes"],
  "change show": ["--json", "--ref", "--root"],
  "change split": ["--json", "--ref", "--root", "--yes"],
  "change status": ["--json", "--root", "--since", "--staged"],
  check: [
    "--ci",
    "--fix",
    "--isolated",
    "--json",
    "--only",
    "--report",
    "--reverse",
    "--root",
    "--since",
    "--write",
  ],
  create: ["--include", "--json", "--root", "--targets", "--yes"],
  dev: ["--jsonl", "--root", "--write"],
  diff: ["--all", "--isolated", "--json", "--root", "--only", "--updated"],
  "eval list": ["--json", "--root"],
  "eval run": ["--json", "--root", "--timeout-ms"],
  "eval status": ["--json", "--root"],
  "eval tail": ["--json", "--lines", "--root"],
  "distribute plan": ["--json", "--root"],
  draft: ["--json", "--root", "--yes"],
  explain: ["--activation", "--json", "--root", "--only"],
  "hooks setup": ["--target", "--scope", "--policy", "--remove", "--yes", "--json", "--root"],
  "hooks context": ["--context-fields", "--event", "--format", "--root"],
  "hooks print": [
    "--agent-runtime",
    "--pre-commit",
    "--pre-push",
    "--runner",
    "--target",
  ],
  "hooks run": ["--root"],
  import: ["--from", "--json", "--kind", "--name", "--root"],
  init: [
    "--adopt",
    "--include",
    "--json",
    "--root",
    "--targets",
    "--yes",
  ],
  list: ["--details", "--json", "--root", "--only"],
  lookup: [
    "--compat",
    "--events",
    "--examples",
    "--field",
    "--fields",
    "--frontmatter",
    "--json",
    "--schema",
    "--values",
  ],
  "lookup features": ["--json"],
  "marketplace check": ["--json", "--root"],
  "marketplace update": ["--json", "--root", "--yes"],
  move: ["--json", "--root", "--yes"],
  new: [
    "--attach",
    "--command",
    "--draft",
    "--event",
    "--id",
    "--in",
    "--json",
    "--name",
    "--preset",
    "--provider",
    "--root",
    "--script",
    "--yes",
  ],
  promote: ["--json", "--root", "--yes"],
  reconcile: ["--json", "--root", "--use", "--yes"],
  refactor: ["--description", "--json", "--reviewed", "--root", "--yes"],
  rename: ["--json", "--root", "--yes"],
  "release amend": ["--json", "--reason", "--reason-file", "--ref", "--root"],
  "release apply": ["--json", "--root", "--yes"],
  "release audit": ["--json", "--root"],
  "release plan": ["--json", "--root"],
  "report show": ["--json"],
  resolve: ["--json", "--root", "--yes"],
  restore: ["--json", "--list", "--root", "--yes"],
  status: ["--activation", "--json", "--root"],
  test: [
    "--background",
    "--claude-setting-sources",
    "--json",
    "--name",
    "--plugin",
    "--prompt",
    "--prompt-file",
    "--root",
    "--target",
    "--timeout-ms",
  ],
  "test list": ["--json", "--root"],
  "test status": ["--json", "--root"],
  "test tail": ["--json", "--lines", "--root"],
  trial: ["--adopt", "--json", "--reviewed", "--root", "--yes"],
  "trial brief": ["--json", "--kind", "--reason"],
  "trial check": ["--json", "--root"],
  "trial facts": ["--json", "--root"],
  "trial compare": ["--at", "--json", "--root"],
  "trial fix": ["--json", "--root"],
  "trial replay": ["--at", "--fixture", "--json", "--root"],
  "trial serve": ["--root", "--write"],
  update: ["--json", "--root", "--yes"],
} as const;

export const HIDDEN_CLI_ROUTES = {
  "test worker": ["--root"],
} as const;

export const FINITE_JSON_ROUTES = [
  "hooks setup",
  "create",
  "draft",
  "init",
  "import",
  "new",
  "promote",
  "check",
  "explain",
  "reconcile",
  "refactor",
  "rename",
  "resolve",
  "move",
  "build",
  "update",
  "diff",
  "restore",
  "status",
  "list",
  "lookup",
  "lookup features",
  "eval list",
  "eval run",
  "eval status",
  "eval tail",
  "test",
  "test status",
  "test list",
  "test tail",
  "trial",
  "trial brief",
  "trial check",
  "trial facts",
  "trial compare",
  "trial fix",
  "trial replay",
  "change add",
  "change amend",
  "change check",
  "change history",
  "change ignore",
  "change list",
  "change migrate",
  "change reason",
  "change refresh",
  "change show",
  "change split",
  "change status",
  "release amend",
  "release apply",
  "release audit",
  "release plan",
  "report show",
  "marketplace check",
  "marketplace update",
  "distribute plan",
] as const;

export const JSONL_ROUTES = ["dev"] as const;

export const STRUCTURED_OUTPUT_EXCEPTIONS = [
  "hooks print:raw-artifact",
  "hooks run:protocol-exit",
  "hooks context:protocol-format",
  "trial serve:protocol-stream",
] as const;

export type CliCommand = (typeof CLI_COMMANDS)[number];
export type CliFlag = keyof typeof CLI_FLAGS;
