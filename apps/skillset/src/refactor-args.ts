import { assertBooleanOption, CliArgReader } from "./cli-arg-reader";
import { resolveCliRoot } from "./cli-arg-values";
import type { CliParseContext } from "./cli-arg-values";
import { CliUsageError } from "./cli-output";
import type { RefactorCommandRequest } from "./refactor-cli";

const OPERATIONS = ["extract", "fold"] as const;

export const parseRefactorCommandRequest = (
  args: readonly string[],
  context: CliParseContext
): RefactorCommandRequest => {
  const reader = new CliArgReader(args, 1);
  const positionals: string[] = [];
  let description: string | undefined;
  let jsonOutput = false;
  let reviewed: string | undefined;
  let rootPath: string | undefined;
  let yes = false;

  while (!reader.done) {
    const positional = reader.readOptionalPositional();
    if (positional !== undefined) {
      if (positionals.length === 3) throw new CliUsageError("skillset: refactor accepts exactly <fold|extract>, <from> and <to>");
      positionals.push(positional);
      continue;
    }
    const option = reader.readOption();
    if (option === undefined) break;
    switch (option.flag) {
      case "--description": {
        description = reader.readRequiredOptionValue(option);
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
          `skillset: refactor only supports --description, --json, --reviewed, --root, and --yes; received ${option.raw}`
        );
      }
    }
  }

  const [operationName, from, to] = positionals;
  const operation = OPERATIONS.find((name) => name === operationName);
  if (operation === undefined) {
    throw new CliUsageError(`skillset: refactor requires fold or extract first${operationName === undefined ? "" : `; received ${operationName}`}`);
  }
  if (from === undefined || to === undefined) throw new CliUsageError(`skillset: refactor ${operation} requires <from> and <to>`);
  // A write names the plan it confirms, and a digest alone confirms nothing.
  if (yes && reviewed === undefined) throw new CliUsageError("skillset: refactor --yes requires --reviewed with the digest the preview printed");
  if (!yes && reviewed !== undefined) throw new CliUsageError("skillset: refactor --reviewed requires --yes");
  if (operation === "fold" && description !== undefined) throw new CliUsageError("skillset: refactor fold does not take --description");
  if (operation === "extract" && description === undefined) {
    throw new CliUsageError("skillset: refactor extract requires --description, the menu text of the new skill");
  }
  return {
    ...(description === undefined ? {} : { description }),
    from,
    jsonOutput,
    operation,
    ...(reviewed === undefined ? {} : { reviewed }),
    rootGiven: rootPath !== undefined,
    rootPath: resolveCliRoot(context, rootPath),
    to,
    yes,
  };
};
