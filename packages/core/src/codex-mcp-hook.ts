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

const validateOptions = (
  { timeout, onFailure, additionalContextLimit }: JsonRecord,
  event: string,
  fail: (reason: string) => never
): void => {
  if (timeout !== undefined) {
    if (
      typeof timeout !== "number" ||
      !Number.isSafeInteger(timeout) ||
      timeout < 1
    ) {
      fail("requires a positive integer timeout in seconds");
    } else if (event === "Interrupt" && timeout > 3) {
      fail("limits timeout to three seconds");
    }
  }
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
  if (!Array.isArray(group.hooks)) {
    fail("requires a group with a hooks array");
  }
  if (group.matcher !== undefined && typeof group.matcher !== "string") {
    fail("requires a string group matcher");
  }
  const { configFields, handlerFieldsByType } = hookProviderCapabilities.codex;
  for (const key of Object.keys(group)) {
    if (!configFields.groupFields.includes(key)) {
      fail(`uses unsupported group field ${key}`);
    }
  }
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
