import { assertBooleanOption, CliArgReader } from "./cli-arg-reader";
import { resolveCliRoot } from "./cli-arg-values";
import type { CliParseContext } from "./cli-arg-values";
import { CliUsageError } from "./cli-output";
import type { TrialCommandRequest } from "./trial-cli";

export const parseTrialCommandRequest = (
  args: readonly string[],
  context: CliParseContext
): TrialCommandRequest => {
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
        const rule = reader.readRequiredOptionValue(option);
        if (rule.trim() === "") throw new CliUsageError("skillset: trial --adopt needs a rule, such as skill/body-lines");
        rules.push(rule);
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
    throw new CliUsageError("skillset: trial requires <draft-path>");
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
    ...(rootPath === undefined ? {} : { givenRoot: rootPath }),
    jsonOutput,
    reviewed,
    rootPath: resolveCliRoot(context, rootPath),
    rules,
    yes,
  };
};
