import { hasUnsupportedLookaround } from "./codex-hook-matcher";
import { hookProviderCapabilities } from "./hook-capabilities";
import type { JsonRecord, JsonValue } from "./types";
import { isJsonRecord } from "./yaml";

// Codex hashes tool arguments as TOML. JSON null has no TOML representation,
// and the JSON reader cannot round-trip integers beyond JavaScript's safe range.
const representable = (value: JsonValue | undefined): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "number") {
    return (
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    );
  }
  if (Array.isArray(value)) {
    return value.every(representable);
  }
  if (isJsonRecord(value)) {
    return Object.values(value).every(representable);
  }
  return true;
};

// Discovery ignores this setting on events that cannot add context.
const contextEvents = new Set([
  "PreToolUse",
  "PostToolUse",
  "SessionStart",
  "UserPromptSubmit",
  "SubagentStart",
]);

const validateTimeout = (
  timeout: JsonValue | undefined,
  event: string,
  fail: (reason: string) => never
): void => {
  if (timeout === undefined) {
    return;
  }
  if (
    typeof timeout !== "number" ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1
  ) {
    fail("requires a positive integer timeout in seconds");
  } else if ((event === "Interrupt" || event === "SessionEnd") && timeout > 3) {
    fail("limits timeout to three seconds");
  }
};

const validateOptions = (
  { type, timeout, onFailure, additionalContextLimit }: JsonRecord,
  event: string,
  fail: (reason: string) => never
): void => {
  validateTimeout(timeout, event, fail);
  if (
    onFailure !== undefined &&
    onFailure !== "continue" &&
    onFailure !== "block"
  ) {
    fail("requires onFailure to be continue or block");
  }
  if (
    onFailure === "block" &&
    (event === "SessionEnd" ||
      event === "PreModelRequest" ||
      event === "PostModelRequest")
  ) {
    fail("cannot use onFailure block");
  }
  if (additionalContextLimit !== undefined) {
    if (!contextEvents.has(event)) {
      fail("cannot use additionalContextLimit");
    }
    if (
      typeof additionalContextLimit !== "number" ||
      !Number.isSafeInteger(additionalContextLimit) ||
      additionalContextLimit < 0
    ) {
      fail("requires a non-negative integer additionalContextLimit");
    } else if (
      type === "mcp_tool" &&
      (additionalContextLimit < 1 || additionalContextLimit > 10_000)
    ) {
      fail("requires an integer additionalContextLimit from 1 to 10000");
    }
  }
};

const validateGroup = (
  group: JsonRecord,
  fail: (reason: string) => never
): void => {
  if (!Array.isArray(group.hooks)) {
    fail("requires a group with a hooks array");
  }
  if (group.matcher !== undefined && typeof group.matcher !== "string") {
    fail("requires a string group matcher");
  }
  if (
    typeof group.matcher === "string" &&
    hasUnsupportedLookaround(group.matcher)
  ) {
    fail("uses invalid matcher look-around syntax");
  }
  const { configFields } = hookProviderCapabilities.codex;
  for (const key of Object.keys(group)) {
    // The shared schema reports the exact field and where to move it.
    if (key !== "statusMessage" && !configFields.groupFields.includes(key)) {
      fail(`uses unsupported group field ${key}`);
    }
  }
};

const validateCommand = (
  handler: JsonRecord,
  fail: (reason: string) => never
): void => {
  if (typeof handler.command !== "string" || !handler.command.trim()) {
    fail("requires a non-empty command string");
  }
  if (
    handler.commandWindows !== undefined &&
    handler.command_windows !== undefined
  ) {
    fail("cannot set both commandWindows and command_windows");
  }
  for (const key of ["commandWindows", "command_windows"]) {
    const override = handler[key];
    if (
      override !== undefined &&
      (typeof override !== "string" || !override.trim())
    ) {
      fail(`requires a non-empty ${key} string`);
    }
  }
};

const validateMcpTool = (
  handler: JsonRecord,
  fail: (reason: string) => never
): void => {
  for (const key of ["server", "tool"]) {
    const name = handler[key];
    if (typeof name !== "string" || !name.trim()) {
      fail(`requires a non-empty ${key} string`);
    }
  }
  const { input } = handler;
  if (input !== undefined && (!isJsonRecord(input) || !representable(input))) {
    fail("requires input to be an object without nulls or unsafe integers");
  }
};

export const validateCodexHookHandler = (
  handler: JsonRecord,
  group: JsonRecord,
  event: string,
  sourcePath: string
): void => {
  const kind = handler.type === "mcp_tool" ? "mcp_tool" : "command";
  const fail = (reason: string): never => {
    throw new Error(
      `skillset: Codex hook file ${sourcePath} ${kind} handler for ${event} ${reason}.`
    );
  };
  validateGroup(group, fail);
  const fields = hookProviderCapabilities.codex.handlerFieldsByType[kind];
  for (const key of Object.keys(handler)) {
    if (!fields?.includes(key)) {
      fail(`uses unsupported field ${key}`);
    }
  }
  if (kind === "mcp_tool") {
    validateMcpTool(handler, fail);
  } else {
    validateCommand(handler, fail);
  }
  validateOptions(handler, event, fail);
};
