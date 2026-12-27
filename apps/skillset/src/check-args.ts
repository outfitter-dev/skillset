import type { SkillsetOptions } from "@skillset/core/internal/types";

import type { CheckCommandRequest } from "./check-cli";
import { assertBooleanOption, CliArgReader } from "./cli-arg-reader";
import {
  mergeBuildMode,
  addOutputKind,
  resolveCliRoot,
} from "./cli-arg-values";
import type { CliParseContext } from "./cli-arg-values";
import { CliUsageError } from "./cli-output";
import { rejectProjectionForeignOption } from "./projection-foreign-args";
import { readImportKind, readImportProvider } from "./source-arg-values";

export const parseCheckCommandRequest = (
  args: readonly string[],
  context: CliParseContext
): CheckCommandRequest => {
  let buildMode: "all" | "updated" | undefined;
  let changeSince: string | undefined;
  let checkOnly: CheckCommandRequest["checkOnly"];
  let lintOnly = false;
  let allOutputs = false;
  let checkWrite = false;
  let ciFix = false;
  let ciMode = false;
  let ciReportPath: string | undefined;
  let isolated = false;
  let reverse = false;
  let jsonOutput = false;
  let jsonlOutput = false;
  let rootPath: string | undefined;
  let scopes: SkillsetOptions["scopes"];
  let yes = false;
  const reader = new CliArgReader(args, 1);

  while (!reader.done) {
    const option = reader.readOption();
    if (option === undefined) {
      break;
    }
    switch (option.flag) {
      case "--root":
        rootPath = reader.readRequiredOptionValue(option);
        break;
      case "--since":
        changeSince = reader.readRequiredOptionValue(option);
        break;
      case "--report":
        ciReportPath = reader.readRequiredOptionValue(option);
        break;
      case "--only": {
        const value = reader.readRequiredOptionValue(option);
        if (value === "lint") {
          lintOnly = true;
          break;
        }
        if (value === "outputs") allOutputs = true;
        else scopes = addOutputKind(scopes, value);
        checkOnly = "outputs";
        break;
      }
      case "--ci":
        assertBooleanOption(option);
        ciMode = true;
        break;
      case "--fix":
        assertBooleanOption(option);
        ciFix = true;
        break;
      case "--reverse":
        assertBooleanOption(option);
        reverse = true;
        break;
      case "--write":
        assertBooleanOption(option);
        checkWrite = true;
        break;
      case "--json":
        assertBooleanOption(option);
        jsonOutput = true;
        break;
      case "--jsonl":
        assertBooleanOption(option);
        jsonlOutput = true;
        break;
      case "--isolated":
        assertBooleanOption(option);
        isolated = true;
        break;
      case "--yes":
        assertBooleanOption(option);
        yes = true;
        break;
      case "--from":
        readImportProvider(reader.readRequiredOptionValue(option));
        break;
      case "--kind":
        readImportKind(reader.readRequiredOptionValue(option));
        break;
      case "--name":
        reader.readRequiredOptionValue(option);
        break;
      case "--updated":
      case "--all":
        assertBooleanOption(option);
        buildMode = mergeBuildMode(
          buildMode,
          option.flag === "--all" ? "all" : "updated"
        );
        break;
      default:
        rejectProjectionForeignOption(reader, option);
        throw new CliUsageError(`skillset: unknown option ${option.raw}`);
    }
  }

  if (reverse && (ciFix || checkWrite)) {
    throw new CliUsageError(
      `skillset: check --reverse cannot be combined with ${ciFix ? "--fix" : "--write"}; --reverse proposes source edits from the changed output, and ${ciFix ? "--fix" : "--write"} would rebuild that output first`
    );
  }
  if (
    reverse &&
    (ciMode ||
      changeSince !== undefined ||
      checkOnly !== undefined ||
      lintOnly ||
      buildMode !== undefined ||
      isolated)
  ) {
    throw new CliUsageError(
      "skillset: check --reverse only combines with --report, --json, and --root"
    );
  }
  if (
    lintOnly &&
    (checkOnly !== undefined ||
      buildMode !== undefined ||
      checkWrite ||
      ciFix ||
      ciMode ||
      ciReportPath !== undefined ||
      isolated)
  ) {
    throw new CliUsageError(
      "skillset: check --only lint only combines with --since, --json, and --root"
    );
  }
  if (lintOnly && changeSince?.trim() === "") {
    throw new CliUsageError("skillset: check --only lint --since needs a Git ref");
  }
  if (lintOnly) checkOnly = "lint";
  if (allOutputs && scopes !== undefined) {
    throw new CliUsageError("skillset: --only outputs cannot be combined with output kinds");
  }
  if (yes) {
    throw new CliUsageError(
      "skillset: check does not take mutation confirmation flags"
    );
  }
  if (ciFix && !ciMode) {
    throw new CliUsageError("skillset: check --fix requires --ci");
  }
  if (checkWrite && ciMode) {
    throw new CliUsageError("skillset: check --ci uses --fix instead of --write");
  }
  if (
    (ciReportPath !== undefined || changeSince !== undefined) &&
    !ciMode &&
    !lintOnly &&
    !reverse
  ) {
    throw new CliUsageError("skillset: --report and --since require check --ci; --since also works with check --only lint, and --report with check --reverse");
  }
  if (
    checkOnly === "outputs" &&
    (ciMode ||
      ciFix ||
      checkWrite ||
      ciReportPath !== undefined ||
      changeSince !== undefined)
  ) {
    throw new CliUsageError(
      "skillset: check --only outputs cannot be combined with CI or write flags"
    );
  }
  if (jsonlOutput) {
    throw new CliUsageError("skillset: --jsonl is only supported with dev");
  }
  if (checkOnly !== "outputs" && buildMode !== undefined) {
    throw new CliUsageError(
      "skillset check does not support --updated or --all; it checks source diagnostics"
    );
  }
  if (isolated && checkOnly !== "outputs") {
    throw new CliUsageError(
      "skillset: --isolated is only supported with build, check --only outputs, or diff"
    );
  }
  return {
    changeSince,
    checkOnly,
    checkWrite,
    ciFix,
    ciMode,
    ciReportPath,
    jsonOutput,
    options: {
      ...(checkOnly === "outputs" && buildMode !== undefined
        ? { buildMode }
        : {}),
      ...(checkOnly === "outputs" && scopes !== undefined ? { scopes } : {}),
      ...(isolated ? { isolated: true } : {}),
    },
    reverse,
    rootPath: resolveCliRoot(context, rootPath),
  };
};
