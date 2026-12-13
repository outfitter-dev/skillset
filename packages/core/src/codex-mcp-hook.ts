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

const inlineRegexFlags = new Set(["i", "m", "s", "u", "U", "x"]);

const inlineExtendedMode = (
  pattern: string,
  start: number,
  current: boolean
):
  | { readonly end: number; readonly scoped: boolean; readonly value: boolean }
  | undefined => {
  let disabling = false;
  let sawFlag = false;
  let value = current;
  for (let index = start; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "-") {
      disabling = true;
      continue;
    }
    if (character !== undefined && inlineRegexFlags.has(character)) {
      sawFlag = true;
      if (character === "x") {
        value = !disabling;
      }
      continue;
    }
    if (sawFlag && (character === ":" || character === ")")) {
      return { end: index, scoped: character === ":", value };
    }
    return undefined;
  }
  return undefined;
};

const isUnsupportedLookaroundPrefix = (prefix: string): boolean =>
  prefix.startsWith("(?=") ||
  prefix.startsWith("(?!") ||
  prefix === "(?<=" ||
  prefix === "(?<!";

// Codex compiles non-list matchers with Rust's regex crate. Detect only the
// look-around forms that crate cannot compile, while leaving other unfamiliar
// constructs to Codex instead of approximating them with JavaScript RegExp.
const hasUnsupportedLookaround = (pattern: string): boolean => {
  let escaped = false;
  let inClass = false;
  let extended = false;
  const extendedScopes: boolean[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (character === "]") {
        inClass = false;
      }
      continue;
    }
    if (character === "[") {
      inClass = true;
      continue;
    }
    if (extended && character === "#") {
      while (index + 1 < pattern.length && pattern[index + 1] !== "\n") {
        index += 1;
      }
      continue;
    }
    if (character === ")") {
      extended = extendedScopes.pop() ?? extended;
      continue;
    }
    if (character !== "(") {
      continue;
    }
    const prefix = pattern.slice(index, index + 4);
    if (isUnsupportedLookaroundPrefix(prefix)) {
      return true;
    }
    const flags = pattern.startsWith("(?", index)
      ? inlineExtendedMode(pattern, index + 2, extended)
      : undefined;
    if (flags?.scoped) {
      extendedScopes.push(extended);
      extended = flags.value;
      index = flags.end;
    } else if (flags) {
      extended = flags.value;
      index = flags.end;
    } else {
      extendedScopes.push(extended);
    }
  }
  return false;
};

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
  } else if (event === "Interrupt" && timeout > 3) {
    fail("limits timeout to three seconds");
  }
};

const validateOptions = (
  { timeout, onFailure, additionalContextLimit }: JsonRecord,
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
    (event === "PreModelRequest" || event === "PostModelRequest")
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
      additionalContextLimit < 1 ||
      additionalContextLimit > 10_000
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
    if (!configFields.groupFields.includes(key)) {
      fail(`uses unsupported group field ${key}`);
    }
  }
};

export const validateCodexMcpHandler = (
  handler: JsonRecord,
  group: JsonRecord,
  event: string,
  sourcePath: string
): void => {
  const fail = (reason: string): never => {
    throw new Error(
      `skillset: Codex hook file ${sourcePath} mcp_tool handler for ${event} ${reason}.`
    );
  };
  validateGroup(group, fail);
  const { handlerFieldsByType } = hookProviderCapabilities.codex;
  const fields = handlerFieldsByType.mcp_tool;
  for (const key of Object.keys(handler)) {
    if (!fields?.includes(key)) {
      fail(`uses unsupported field ${key}`);
    }
  }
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
  validateOptions(handler, event, fail);
};

export const validateCodexHookHandler = (
  handler: JsonRecord,
  group: JsonRecord,
  event: string,
  sourcePath: string
): void => {
  if (handler.type === "mcp_tool") {
    validateCodexMcpHandler(handler, group, event, sourcePath);
    return;
  }
  const fail = (reason: string): never => {
    throw new Error(
      `skillset: Codex hook file ${sourcePath} command handler for ${event} ${reason}.`
    );
  };
  validateGroup(group, fail);
  if (typeof handler.command !== "string" || !handler.command.trim()) {
    fail("requires a non-empty command string");
  }
  validateTimeout(handler.timeout, event, fail);
};
