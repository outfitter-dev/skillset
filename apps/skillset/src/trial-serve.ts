import { stat } from "node:fs/promises";

import type { SkillsetCliResult } from "@skillset/schema";

import { cliFailureResult, CliUsageError } from "./cli-output";
import { cliVersion } from "./cli-version";
import { onClosedOutput } from "./closed-output";
import { serveMcp, type McpTool, type McpToolResult } from "./mcp-stdio";
import { parseFactId, RULE_AUTHORING_COMMANDS, ruleAuthoringResultFor, type RuleAuthoringOperation } from "./rule-authoring";

type Args = Record<string, unknown>;

/** The tool that writes. It exists only on a server started with `--write`. */
export const ADOPT_TOOL = "trial_adopt";

const text = (description: string) => ({ description, type: "string" });
const RULES = { description: "Rule ids, such as skill/body-lines.", items: { type: "string" }, type: "array" };
const DRAFT = text("The draft policy file, as a path from the workspace root.");

const schema = (properties: Record<string, unknown>, required: readonly string[]) =>
  ({ additionalProperties: false, properties, required, type: "object" });

/**
 * A wrong argument is the caller's to fix, so it is said in the words a command
 * line would use. A blank one is refused by the operation, for both alike.
 */
function reader(tool: string, args: Args, known: readonly string[]) {
  const unknown = Object.keys(args).find((key) => !known.includes(key));
  if (unknown !== undefined) throw new CliUsageError(`skillset: ${tool} takes ${known.join(", ") || "no arguments"}; received ${unknown}`);
  return {
    list(key: string, what = "rule ids"): readonly string[] {
      const value = args[key] ?? [];
      if (!Array.isArray(value) || value.some((one) => typeof one !== "string")) {
        throw new CliUsageError(`skillset: ${tool} needs ${key} as a list of ${what}`);
      }
      return value as readonly string[];
    },
    text(key: string): string {
      const value = args[key];
      if (typeof value !== "string") throw new CliUsageError(`skillset: ${tool} needs ${key} as text`);
      return value;
    },
  };
}

interface ToolSource {
  readonly command: RuleAuthoringOperation["kind"];
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly name: string;
  readonly operation: (args: Args) => RuleAuthoringOperation;
  readonly title: string;
  readonly writes?: true;
}

const TOOLS: readonly ToolSource[] = [
  {
    command: "facts",
    description: "List every fact a lint rule can read: its subject, kind, unit, phases, and meaning, with how many values this workspace has and one of them. Start here to see whether a fact answers the rule you have in mind. Same result as `skillset trial facts --json`.",
    inputSchema: schema({}, []),
    name: "trial_facts",
    operation: (args) => {
      reader("trial_facts", args, []);
      return { kind: "facts" };
    },
    title: "List lint facts",
  },
  {
    command: "check",
    description: "Read a draft policy, a lint package, or the workspace's lint policy as data and report each problem with its file, setting, and line, each example with what the rule did with it, whether each example with `promise: policy` satisfies the whole policy, and each fact a rule names that doesn't exist. Works when the workspace can't be rendered. Same result as `skillset trial check <path> --json`.",
    inputSchema: schema({ path: text("A draft file, a package directory, or a package manifest, as a path from the workspace root.") }, ["path"]),
    name: "trial_check",
    operation: (args) => ({ kind: "check", path: reader("trial_check", args, ["path"]).text("path") }),
    title: "Check a draft, a package, or the policy",
  },
  {
    command: "brief",
    description: "When no fact answers a rule, get what to ask for: the intent word for word, the facts the subject has, a proposed package that fails to load for that one reason, the error it fails with, and the evidence a request needs. The brief is text to pass on. It is never a rule, writes nothing, and never offers another fact as a stand-in. Same result as `skillset trial brief <subject>/<name> --kind <kind> --reason <intent> --json`.",
    inputSchema: schema({
      fact: text("The fact you would need, as <subject>/<name>, such as skill/codeBlockCount. The subject is skill, plugin, or workspace."),
      intent: text("What the rule should catch, in the author's own words."),
      kind: { description: "count for a number to compare, text for a property to test.", enum: ["count", "text"], type: "string" },
    }, ["fact", "intent", "kind"]),
    name: "trial_brief",
    operation: (args) => {
      const read = reader("trial_brief", args, ["fact", "intent", "kind"]);
      const kind = read.text("kind");
      if (kind !== "count" && kind !== "text") throw new CliUsageError(`skillset: trial_brief needs kind as count or text; received ${kind}`);
      return { kind: "brief", request: { ...parseFactId(read.text("fact")), intent: read.text("intent"), kind } };
    },
    title: "Brief a missing fact",
  },
  {
    command: "trial",
    description: "Preview what a draft policy changes: each example's outcome, the findings it adds, removes, and changes, the lint status on each side, the entries adoption would write, the digest that names what was reviewed, and in `adoptCommand` the command that adopts it. Writes nothing. Same result as `skillset trial <draft> [--adopt <rule>]... --json`.",
    inputSchema: schema({ draft: DRAFT, rules: { ...RULES, description: "The rules of the draft to try. Every rule it sets, when left out." } }, ["draft"]),
    name: "trial_preview",
    operation: (args) => {
      const read = reader("trial_preview", args, ["draft", "rules"]);
      return { draftPath: read.text("draft"), kind: "trial", rules: read.list("rules") };
    },
    title: "Preview a draft",
  },
  {
    command: "fix",
    description: "Try suggested fixes for lint findings before anyone edits the source. Each patch is a unified diff of authored source, applied and rendered alone in a disposable copy, and lint there is compared with lint now. Get each fix's state (works, regression, no-effect, does-not-render, incomplete, unusable), the findings it removes, adds, and changes, and in `works` the ones that are valid. Writes nothing. Same result as `skillset trial fix <patch>... --json`.",
    inputSchema: schema({ patches: { description: "Each patch file to try, as a path from the workspace root. At least one.", items: { type: "string" }, minItems: 1, type: "array" } }, ["patches"]),
    name: "trial_fix",
    operation: (args) => ({ kind: "fix", paths: reader("trial_fix", args, ["patches"]).list("patches", "paths") }),
    title: "Try suggested fixes",
  },
  {
    command: "replay",
    description: "Judge pinned snapshots of the workspace with the rules of one draft, to choose a limit from more than the current checkout. A revision comes from the Git objects in this clone, and a fixture is a directory of the workspace that is a workspace itself. Get each snapshot's state (judged, incomplete, missing, unusable), what each rule found, the measured value of every unit, and what changed from each revision to the next. Nothing is fetched, checked out, or run. Writes nothing. Same result as `skillset trial replay <draft> --at <revision> --fixture <path> --json`.",
    inputSchema: schema({
      draft: { description: "The draft, as a path from the workspace root.", type: "string" },
      fixtures: { description: "Directories to judge, as paths from the workspace root.", items: { type: "string" }, type: "array" },
      revisions: { description: "Git revisions to judge, in the order to compare them.", items: { type: "string" }, type: "array" },
    }, ["draft"]),
    name: "trial_replay",
    operation: (args) => {
      const read = reader("trial_replay", args, ["draft", "fixtures", "revisions"]);
      return { draftPath: read.text("draft"), fixtures: read.list("fixtures", "paths"), kind: "replay", revisions: read.list("revisions", "revisions") };
    },
    title: "Replay a draft",
  },
  {
    command: "compare",
    description: "Tell a workspace that got better from a lint policy that got weaker, between two Git revisions. The content of each is judged by the policy of each. Get every finding that differs with its cause (content, policy, both, either, together, unknown) and the setting on each side, findings that the later policy hides, each policy change with whether it is weaker, and examples of the earlier policy that no rule reports now. This is evidence and doesn't judge the change. Nothing is fetched, checked out, or run. Writes nothing. Same result as `skillset trial compare --at <before> --at <after> --json`.",
    inputSchema: schema({
      after: { description: "The later Git revision, such as HEAD.", type: "string" },
      before: { description: "The earlier Git revision, such as main.", type: "string" },
    }, ["before", "after"]),
    name: "trial_compare",
    operation: (args) => {
      const read = reader("trial_compare", args, ["after", "before"]);
      return { after: read.text("after"), before: read.text("before"), kind: "compare" };
    },
    title: "Compare two revisions",
  },
  {
    command: "trial",
    description: "Write the named rules of a draft, and the package entries they need, into the workspace's lint policy file. It writes only when `reviewed` is the digest of a preview of the same rules and nothing reviewed has changed since. The result lists each entry written, where it came from, and how to reverse it. Ask the person before calling this. Same result as `skillset trial <draft> --adopt <rule>... --reviewed <digest> --yes --json`.",
    inputSchema: schema({
      draft: DRAFT,
      reviewed: text("The digest that the preview of these rules returned."),
      rules: { ...RULES, description: "Each rule to adopt. At least one.", minItems: 1 },
    }, ["draft", "reviewed", "rules"]),
    name: ADOPT_TOOL,
    operation: (args) => {
      const read = reader(ADOPT_TOOL, args, ["draft", "reviewed", "rules"]);
      const rules = read.list("rules");
      if (rules.length === 0) throw new CliUsageError(`skillset: ${ADOPT_TOOL} writes only the rules it is given; name each one`);
      return { adopt: { reviewed: read.text("reviewed") }, draftPath: read.text("draft"), kind: "trial", rules };
    },
    title: "Adopt reviewed rules",
    writes: true,
  },
];

const toolResult = (result: SkillsetCliResult): McpToolResult => ({
  content: [{ text: JSON.stringify(result), type: "text" }],
  isError: !result.ok,
  structuredContent: result as unknown as Record<string, unknown>,
});

/** The tools of one server. Without `write`, the one that writes is not among them. */
export function ruleAuthoringTools(rootPath: string, { write }: { readonly write: boolean }): readonly McpTool[] {
  return TOOLS.filter(({ writes }) => write || writes !== true).map(({ command, description, inputSchema, name, operation, title, writes }) => ({
    annotations: writes === true
      ? { destructiveHint: false, idempotentHint: true, openWorldHint: false, readOnlyHint: false }
      : { openWorldHint: false, readOnlyHint: true },
    call: async (args) => {
      let parsed: RuleAuthoringOperation;
      try {
        parsed = operation(args);
      } catch (error) {
        return toolResult(cliFailureResult(RULE_AUTHORING_COMMANDS[command], error));
      }
      return toolResult(await ruleAuthoringResultFor(rootPath, parsed));
    },
    description,
    inputSchema,
    name,
    title,
  }));
}

export interface TrialServeRequest {
  readonly rootPath: string;
  readonly write: boolean;
}

/**
 * Serve the rule authoring tools for one workspace over standard input and
 * output until the input closes. The workspace is fixed here and no tool takes
 * another. The server opens no network connection and runs nothing from the
 * workspace. The one program it can start is Git: `git check-ignore`, to
 * learn whether Git ignores an output directory, `git apply`, to apply a patch
 * in a disposable copy, and `git rev-parse`, `git ls-tree`, and
 * `git cat-file`, to read a revision. Git reads its own configuration for
 * that. Everything else it reads is in the workspace.
 */
export async function runTrialServe({ rootPath, write }: TrialServeRequest): Promise<void> {
  const isDirectory = await stat(rootPath).then((entry) => entry.isDirectory(), () => false);
  if (!isDirectory) throw new CliUsageError(`skillset: trial serve needs a workspace directory; ${rootPath} is not one`, "trial serve");
  process.stderr.write(`skillset: serving lint rule tools for ${rootPath} over stdio, ${write ? "with adoption on" : "read-only"}\n`);
  const stop = new AbortController();
  onClosedOutput(() => {
    stop.abort();
    process.stdin.destroy();
  });
  await serveMcp({
    input: process.stdin,
    instructions: [
      "Tools for writing a lint rule for one Skillset workspace, in the order an author works: trial_facts to see what a rule can read, trial_check to validate a draft or a package and its examples, trial_brief when no fact answers the rule, trial_preview to see what a draft changes, trial_replay to see what a draft reports at earlier revisions, trial_compare to see whether content or policy changed the findings, and trial_fix to see whether a suggested fix for a finding breaks another rule.",
      write
        ? "trial_adopt writes the reviewed rules to the workspace's lint policy file. Call it only after the person has seen the preview and asked for it, with the digest that preview returned."
        : "This server is read-only. To adopt rules, a person runs the command that trial_preview returns in data.adoptCommand, or restarts the server with --write.",
      "Every tool returns the document that the matching skillset command prints with --json.",
    ].join(" "),
    name: "skillset",
    refusal: (tool) => tool === ADOPT_TOOL && !write
      ? "This server is read-only, so it can't adopt rules. A person can restart it with --write, or run the command that trial_preview returns in data.adoptCommand."
      : undefined,
    signal: stop.signal,
    tools: ruleAuthoringTools(rootPath, { write }),
    version: cliVersion,
    write: (line) => void process.stdout.write(line),
  });
}
