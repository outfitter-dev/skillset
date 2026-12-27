import { assertBooleanOption, CliArgReader, type CliOptionToken } from "./cli-arg-reader";
import { resolveCliRoot } from "./cli-arg-values";
import type { CliParseContext } from "./cli-arg-values";
import { CliUsageError } from "./cli-output";
import { parseFactId } from "./rule-authoring";
import type { TrialCommandRequest } from "./trial-cli";

const SUBCOMMANDS = ["brief", "check", "facts", "fix", "replay", "compare", "serve"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

const FLAGS = {
  brief: ["--kind", "--reason", "--json"],
  check: ["--json", "--root"],
  facts: ["--json", "--root"],
  fix: ["--json", "--root"],
  compare: ["--at", "--json", "--root"],
  replay: ["--at", "--fixture", "--json", "--root"],
  serve: ["--write", "--root"],
} as const satisfies Record<Subcommand, readonly string[]>;

const POSITIONAL: Readonly<Partial<Record<Subcommand, string>>> = { brief: "<subject>/<name>", check: "<path>", fix: "<patch>...", replay: "<draft-path>" };

/**
 * `trial <draft-path>` previews or adopts. Each name in `SUBCOMMANDS` is
 * another step of writing a rule. No draft can have one of those names,
 * because a draft ends in `.yaml` or `.json`.
 */
export const parseTrialCommandRequest = (
  args: readonly string[],
  context: CliParseContext
): TrialCommandRequest => {
  const subcommand = SUBCOMMANDS.find((name) => name === args[1]);
  return subcommand === undefined ? parsePreview(args, context) : parseSubcommand(subcommand, args, context);
};

function parseSubcommand(subcommand: Subcommand, args: readonly string[], context: CliParseContext): TrialCommandRequest {
  const reader = new CliArgReader(args, 2);
  const route = `trial ${subcommand}`;
  const flags: Record<string, string | true> = {};
  const repeated: Record<"--at" | "--fixture", string[]> = { "--at": [], "--fixture": [] };
  const positionals: string[] = [];
  while (!reader.done) {
    const value = reader.readOptionalPositional();
    if (value !== undefined) {
      if (POSITIONAL[subcommand] === undefined || (positionals.length > 0 && subcommand !== "fix")) {
        throw new CliUsageError(`skillset: ${route} accepts ${POSITIONAL[subcommand] === undefined ? "no positional argument" : `exactly ${POSITIONAL[subcommand]}`}`);
      }
      positionals.push(value);
      continue;
    }
    const option = reader.readOption() as CliOptionToken;
    if (!(FLAGS[subcommand] as readonly string[]).includes(option.flag)) {
      throw new CliUsageError(`skillset: ${route} only supports ${FLAGS[subcommand].join(", ").replace(/, ([^,]+)$/u, ", and $1")}; received ${option.raw}`);
    }
    if (option.flag === "--json" || option.flag === "--write") {
      assertBooleanOption(option);
      flags[option.flag] = true;
    } else if (option.flag === "--at" || option.flag === "--fixture") repeated[option.flag].push(reader.readRequiredOptionValue(option));
    else flags[option.flag] = reader.readRequiredOptionValue(option);
  }
  const [positional] = positionals;
  const text = (flag: string): string | undefined => typeof flags[flag] === "string" ? flags[flag] : undefined;
  const need = <Value>(value: Value | undefined, what: string): Value => {
    if (value === undefined) throw new CliUsageError(`skillset: ${route} requires ${what}`);
    return value;
  };
  const output = { jsonOutput: flags["--json"] === true, rootPath: resolveCliRoot(context, text("--root")) };
  switch (subcommand) {
    case "brief": {
      const kind = need(text("--kind"), "--kind count or --kind text");
      if (kind !== "count" && kind !== "text") throw new CliUsageError(`skillset: ${route} --kind must be count or text; received ${kind}`);
      return {
        ...output,
        request: { ...parseFactId(need(positional, POSITIONAL.brief ?? "")), intent: need(text("--reason"), "--reason with what the rule should catch"), kind },
        subcommand,
      };
    }
    case "check": return { ...output, path: need(positional, POSITIONAL.check ?? ""), subcommand };
    case "facts": return { ...output, subcommand };
    case "fix": {
      need(positional, "at least one <patch>");
      return { ...output, paths: positionals, subcommand };
    }
    case "compare": {
      const [before, after = "HEAD", ...rest] = repeated["--at"];
      if (before === undefined || rest.length > 0) {
        throw new CliUsageError(`skillset: ${route} requires --at for the earlier revision, and takes one more for the later`);
      }
      return { ...output, after, before, subcommand };
    }
    case "replay": {
      const draftPath = need(positional, POSITIONAL.replay ?? "");
      if (repeated["--at"].length + repeated["--fixture"].length === 0) {
        throw new CliUsageError(`skillset: ${route} requires a snapshot; name a Git revision with --at, or a directory with --fixture`);
      }
      return { ...output, draftPath, fixtures: repeated["--fixture"], revisions: repeated["--at"], subcommand };
    }
    case "serve": return { rootPath: output.rootPath, subcommand, write: flags["--write"] === true };
  }
}

function parsePreview(args: readonly string[], context: CliParseContext): TrialCommandRequest {
  const reader = new CliArgReader(args, 1);
  const rules: string[] = [];
  let draftPath: string | undefined;
  let jsonOutput = false;
  let reviewed: string | undefined;
  let rootPath: string | undefined;
  let yes = false;

  while (!reader.done) {
    const positional = reader.readOptionalPositional();
    if (positional !== undefined) {
      if (draftPath === undefined) draftPath = positional;
      else throw new CliUsageError("skillset: trial accepts exactly <draft-path>");
      continue;
    }
    const option = reader.readOption();
    if (option === undefined) break;
    switch (option.flag) {
      case "--adopt": {
        rules.push(reader.readRequiredOptionValue(option));
        break;
      }
      case "--json": {
        assertBooleanOption(option);
        jsonOutput = true;
        break;
      }
      case "--reviewed": {
        reviewed = reader.readRequiredOptionValue(option);
        break;
      }
      case "--root": {
        rootPath = reader.readRequiredOptionValue(option);
        break;
      }
      case "--yes": {
        assertBooleanOption(option);
        yes = true;
        break;
      }
      default: {
        throw new CliUsageError(
          `skillset: trial only supports --adopt, --reviewed, --yes, --json, and --root; received ${option.raw}`
        );
      }
    }
  }

  if (draftPath === undefined) {
    throw new CliUsageError("skillset: trial requires <draft-path>, or one of facts, check, brief, fix, replay, compare, and serve");
  }
  if (yes && (rules.length === 0 || reviewed === undefined)) {
    throw new CliUsageError(
      "skillset: trial --yes writes only the rules it is given; name each with --adopt, and give the digest of the preview you reviewed with --reviewed"
    );
  }
  if (!yes && reviewed !== undefined) {
    throw new CliUsageError("skillset: trial --reviewed confirms an adoption, so it needs --yes");
  }
  return {
    draftPath,
    jsonOutput,
    reviewed,
    rootPath: resolveCliRoot(context, rootPath),
    rules,
    yes,
  };
}
