import { sourceUnitSelector } from "@skillset/core/internal/source-unit-selector";
import type { SkillsetOptions } from "@skillset/core/internal/types";

import type { ChangeCommandRequest } from "./change-cli";
import type { ChangeBump } from "./change-entries";
import type { ChangeReasonInput, ChangeSubcommand } from "./change-workflow";
import { assertBooleanOption, CliArgReader } from "./cli-arg-reader";
import { mergeBuildMode, resolveCliRoot, tokenizeCsv } from "./cli-arg-values";
import type { CliParseContext } from "./cli-arg-values";
import { CliUsageError } from "./cli-output";
import { readImportKind, readImportProvider } from "./source-arg-values";

export const parseChangeCommandRequest = (
  args: readonly string[],
  context: CliParseContext
): ChangeCommandRequest => {
  const changeSubcommand = readChangeSubcommand(args[1]);
  let index = 2;
  let changeRef: string | undefined;
  const positionalRef = args[index];
  if (
    supportsPositionalRef(changeSubcommand) &&
    positionalRef !== undefined &&
    !positionalRef.startsWith("--")
  ) {
    changeRef = positionalRef;
    index += 1;
  }

  let buildMode: "all" | "updated" | undefined;
  let changeAppend = false;
  let changeBump: ChangeBump | undefined;
  let changeGroup: string | undefined;
  let changeReason: ChangeReasonInput | undefined;
  let changeScopes: readonly string[] | undefined;
  let changeSince: string | undefined;
  let changeStaged = false;
  let jsonOutput = false;
  let reconcileChoice: "output" | "source" | undefined;
  let rootPath: string | undefined;
  let yes = false;
  const reader = new CliArgReader(args, index);
  while (!reader.done) {
    const option = reader.readOption();
    if (option === undefined) break;
    switch (option.flag) {
      case "--root":
        rootPath = reader.readRequiredOptionValue(option);
        break;
      case "--ref":
        changeRef = reader.readRequiredOptionValue(option);
        break;
      case "--since":
        changeSince = reader.readRequiredOptionValue(option);
        break;
      case "--group":
        changeGroup = reader.readRequiredOptionValue(option);
        break;
      case "--reason":
        changeReason = setChangeReason(
          changeReason,
          readInlineReason(reader.readRequiredOptionValue(option))
        );
        break;
      case "--reason-file":
        changeReason = setChangeReason(changeReason, {
          kind: "file",
          path: reader.readRequiredOptionValue(option),
        });
        break;
      case "--bump":
        changeBump = readChangeBump(reader.readRequiredOptionValue(option));
        break;
      case "--use": {
        const value = reader.readRequiredOptionValue(option);
        if (value !== "source" && value !== "output") {
          throw new CliUsageError("skillset: --use expects source or output");
        }
        reconcileChoice = value;
        break;
      }
      case "--append":
        assertBooleanOption(option);
        changeAppend = true;
        break;
      case "--staged":
        assertBooleanOption(option);
        changeStaged = true;
        break;
      case "--yes":
        assertBooleanOption(option);
        yes = true;
        break;
      case "--json":
        assertBooleanOption(option);
        jsonOutput = true;
        break;
      case "--updated":
      case "--all":
        assertBooleanOption(option);
        buildMode = mergeBuildMode(
          buildMode,
          option.flag === "--all" ? "all" : "updated"
        );
        break;
      case "--name":
        reader.readRequiredOptionValue(option);
        break;
      case "--kind":
        readImportKind(reader.readRequiredOptionValue(option));
        break;
      case "--from":
        readImportProvider(reader.readRequiredOptionValue(option));
        break;
      default:
        if ((changeSubcommand === "add" || changeSubcommand === "split") && !option.raw.startsWith("-")) {
          changeScopes = [...(changeScopes ?? []), ...readChangeScopes(option.raw)];
          break;
        }
        throw new CliUsageError(`skillset: unknown option ${option.raw}`);
    }
  }

  validateChangeOptions(changeSubcommand, {
    append: changeAppend,
    buildMode,
    bump: changeBump,
    group: changeGroup,
    reason: changeReason,
    ref: changeRef,
    scopes: changeScopes,
    since: changeSince,
    staged: changeStaged,
    yes,
  });
  if (reconcileChoice !== undefined) {
    throw new CliUsageError("skillset: --use is only supported with reconcile");
  }
  validateRequiredChangeInputs(changeSubcommand, {
    bump: changeBump,
    ref: changeRef,
    scopes: changeScopes,
  });
  const options: SkillsetOptions = {
    ...(buildMode === undefined ? {} : { buildMode }),
  };
  return {
    changeAppend,
    changeBump,
    changeGroup,
    changeReason,
    changeRef,
    changeScopes,
    changeSince,
    changeStaged,
    changeSubcommand,
    jsonOutput,
    options,
    rootPath: resolveCliRoot(context, rootPath),
    yes,
  };
};

export const isChangeSubcommand = (
  value: string | undefined
): value is ChangeSubcommand =>
  value === "add" ||
  value === "amend" ||
  value === "check" ||
  value === "history" ||
  value === "ignore" ||
  value === "list" ||
  value === "migrate" ||
  value === "reason" ||
  value === "refresh" ||
  value === "show" ||
  value === "split" ||
  value === "status";

export const readChangeScopes = (value: string): readonly string[] => {
  const scopes = tokenizeCsv(value);
  if (scopes.length === 0) {
    throw new CliUsageError(
      "skillset: expected a source unit"
    );
  }
  return scopes.map(sourceUnitSelector);
};

export const readChangeBump = (value: string): ChangeBump => {
  if (
    value === "major" ||
    value === "minor" ||
    value === "none" ||
    value === "patch"
  ) {
    return value;
  }
  throw new CliUsageError("skillset: expected --bump major, minor, patch, or none");
};

export const setChangeReason = (
  current: ChangeReasonInput | undefined,
  next: ChangeReasonInput
): ChangeReasonInput => {
  if (current !== undefined) {
    throw new CliUsageError("skillset: pass only one of --reason or --reason-file");
  }
  return next;
};

const readChangeSubcommand = (value: string | undefined): ChangeSubcommand => {
  if (isChangeSubcommand(value)) return value;
  throw new CliUsageError(
    "skillset: expected change subcommand add, amend, check, history, ignore, list, migrate, reason, refresh, show, split, or status"
  );
};

const supportsPositionalRef = (subcommand: ChangeSubcommand): boolean =>
  subcommand === "amend" ||
  subcommand === "check" ||
  subcommand === "history" ||
  subcommand === "ignore" ||
  subcommand === "reason" ||
  subcommand === "refresh" ||
  subcommand === "show" ||
  subcommand === "split";

const readInlineReason = (value: string): ChangeReasonInput =>
  value === "-" ? { kind: "stdin" } : { kind: "inline", value };

const validateChangeOptions = (
  subcommand: ChangeSubcommand,
  change: {
    readonly append: boolean;
    readonly buildMode: "all" | "updated" | undefined;
    readonly bump: ChangeBump | undefined;
    readonly group: string | undefined;
    readonly reason: ChangeReasonInput | undefined;
    readonly ref: string | undefined;
    readonly scopes: readonly string[] | undefined;
    readonly since: string | undefined;
    readonly staged: boolean;
    readonly yes: boolean;
  }
): void => {
  if (subcommand === "refresh" && change.buildMode !== undefined) {
    throw new CliUsageError("skillset: change refresh only supports @ref, --ref, --since, --yes, --json, and --root");
  }
  if (subcommand === "ignore" && (change.buildMode !== undefined || change.since !== undefined)) {
    throw new CliUsageError("skillset: change ignore only supports @ref, --ref, --yes, --json, and --root");
  }
  if (subcommand === "split" && (change.buildMode !== undefined || change.since !== undefined)) {
    throw new CliUsageError("skillset: change split only supports @ref, source units, --ref, --yes, --json, and --root");
  }
  if (change.yes && subcommand !== "ignore" && subcommand !== "migrate" && subcommand !== "refresh" && subcommand !== "split") {
    throw new CliUsageError("skillset: --yes is only supported with change ignore, change migrate, change refresh, or change split");
  }
  if (change.append && subcommand !== "reason") {
    throw new CliUsageError("skillset: --append is only supported with change reason");
  }
  if (change.bump !== undefined && subcommand !== "add") {
    throw new CliUsageError("skillset: --bump is only supported with change add");
  }
  if (
    change.group !== undefined &&
    subcommand !== "add" &&
    subcommand !== "list"
  ) {
    throw new CliUsageError(
      "skillset: --group is only supported with change add or change list"
    );
  }
  if (
    change.reason !== undefined &&
    subcommand !== "add" &&
    subcommand !== "amend" &&
    subcommand !== "reason"
  ) {
    throw new CliUsageError(
      "skillset: --reason and --reason-file are only supported with change add, change amend, or change reason"
    );
  }
  if (change.ref !== undefined && !supportsPositionalRef(subcommand)) {
    throw new CliUsageError(
      "skillset: --ref is only supported with change amend, change check, change history, change ignore, change reason, change refresh, change show, or change split"
    );
  }
  if (change.scopes !== undefined && subcommand !== "add" && subcommand !== "split") {
    throw new CliUsageError(
      "skillset: source units are only supported with change add or change split"
    );
  }
  if (change.staged && subcommand !== "check" && subcommand !== "status") {
    throw new CliUsageError(
      "skillset: --staged is only supported with change status or change check"
    );
  }
};

const validateRequiredChangeInputs = (
  subcommand: ChangeSubcommand,
  change: {
    readonly bump: ChangeBump | undefined;
    readonly ref: string | undefined;
    readonly scopes: readonly string[] | undefined;
  }
): void => {
  if (subcommand === "add" && change.scopes === undefined) {
    throw new CliUsageError("skillset: change add requires at least one source unit");
  }
  if (subcommand === "add" && change.bump === undefined) {
    throw new CliUsageError(
      "skillset: change add requires --bump major, minor, patch, or none"
    );
  }
  if (
    (subcommand === "amend" ||
      subcommand === "ignore" ||
      subcommand === "reason" ||
      subcommand === "show" ||
      subcommand === "split") &&
    change.ref === undefined
  ) {
    throw new CliUsageError(`skillset: change ${subcommand} requires @ref`);
  }
  if (subcommand === "split" && change.scopes === undefined) {
    throw new CliUsageError("skillset: change split requires at least one source unit to move");
  }
};
