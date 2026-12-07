import { parse } from "jsonc-parser/lib/esm/main.js";
import type { ParseError } from "jsonc-parser/lib/esm/main.js";

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import {
  CLAUDE_SETTINGS_PATH,
  SETUP_MARKER_PREFIX,
} from "../surfaces/native";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsedSettings = (content: string): Result<Record<string, unknown>> => {
  const errors: ParseError[] = [];
  const value: unknown = parse(content, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    return err(`${CLAUDE_SETTINGS_PATH}: existing file is not parseable JSON`);
  }
  if (!record(value)) {
    return err(`${CLAUDE_SETTINGS_PATH}: settings must be a JSON object`);
  }
  return ok(value);
};

/** Recognize one hook, never the other hooks that happen to share its group. */
export const isBinerSetupHook = (value: unknown): boolean =>
  record(value) &&
  typeof value["command"] === "string" &&
  value["command"].startsWith(`${SETUP_MARKER_PREFIX} `);

/** Field-level ownership records retain the exact last managed link array. */
export const claudeLinkDirectories = (
  content: string
): Result<readonly string[] | null> => {
  const parsed = parsedSettings(content);
  if (!parsed.ok) {
    return parsed;
  }
  const { worktree } = parsed.value;
  if (worktree === undefined) {
    return ok(null);
  }
  if (!record(worktree)) {
    return err(`${CLAUDE_SETTINGS_PATH}: worktree must be an object`);
  }
  const links = worktree["symlinkDirectories"];
  if (links === undefined) {
    return ok(null);
  }
  if (
    !Array.isArray(links) ||
    !links.every((value): value is string => typeof value === "string")
  ) {
    return err(
      `${CLAUDE_SETTINGS_PATH}: worktree.symlinkDirectories must contain strings`
    );
  }
  return ok(links);
};

/** A group containing user hooks cannot be replaced or removed as one entry. */
export const validateClaudeSettings = (content: string): Result<null> => {
  const parsed = parsedSettings(content);
  if (!parsed.ok) {
    return parsed;
  }
  const { hooks } = parsed.value;
  const groups = record(hooks) ? hooks["SessionStart"] : undefined;
  if (!Array.isArray(groups)) {
    return ok(null);
  }
  for (const group of groups) {
    const entries = record(group) ? group["hooks"] : undefined;
    if (
      Array.isArray(entries) &&
      entries.some(isBinerSetupHook) &&
      !entries.every(isBinerSetupHook)
    ) {
      return err(
        `${CLAUDE_SETTINGS_PATH}: a SessionStart group mixes managed setup with user hooks; split the hooks into separate groups before applying`
      );
    }
  }
  return ok(null);
};
