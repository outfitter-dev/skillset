/**
 * Claude Code native-mode adapter (v0.1: native mode only).
 *
 * - `.worktreeinclude` from `[share] copy` (gitignore syntax; Claude copies
 *   gitignored matches into worktrees it creates)
 * - `worktree.symlinkDirectories` in `.claude/settings.json` from
 *   `[share] link` (field-level ownership via the BNR-6 ownership layer)
 * - `[setup]` compiled to a STARTUP-SCOPED SessionStart hook
 *   (`matcher: "startup"`) — SessionStart also fires on resume/clear/
 *   compact/fork, so unscoped wiring would rerun setup constantly. Setup is
 *   best-effort (SessionStart failures don't block startup) and commands
 *   must be idempotent regardless.
 * - NO teardown compilation: SessionEnd means session termination, not
 *   worktree removal — compiling [teardown] there could delete build state
 *   on /clear or a session switch.
 * - NO baseRef emission: base selection belongs to the creating platform.
 * - No lifecycle hooks installed; this narrows anthropics/claude-code#27744
 *   for startup-created worktrees only (honest gap, probed not claimed).
 */

import { activatingSurfaces } from "../capabilities";
import { ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import type {
  EmitterAdapter,
  JsonOp,
  JsonValue,
  PlannedSurface,
} from "../emit/types";
import { EMITTER_FORMAT_VERSION } from "../emit/types";
import {
  CLAUDE_SETTINGS_PATH,
  SETUP_MARKER_PREFIX,
} from "../surfaces/native";
import { isBinerSetupHook, validateClaudeSettings } from "./claude-existing";
import { composePosixCommand } from "./os-command";

export {
  CLAUDE_SETTINGS_PATH,
  SETUP_MARKER_PREFIX,
} from "../surfaces/native";

const isJsonArray = (value: JsonValue): value is readonly JsonValue[] =>
  Array.isArray(value);

const asRecord = (
  value: JsonValue
): Readonly<Record<string, JsonValue>> | null => {
  if (typeof value !== "object" || value === null || isJsonArray(value)) {
    return null;
  }
  return value;
};

export const isBinerSessionStartEntry = (entry: JsonValue): boolean => {
  const record = asRecord(entry);
  if (record === null) {
    return false;
  }
  const { hooks } = record;
  if (!Array.isArray(hooks)) {
    return false;
  }
  return hooks.some(isBinerSetupHook);
};

const settingsRetirementOps = (): readonly JsonOp[] => [
  {
    isManaged: isBinerSessionStartEntry,
    keyPath: ["hooks", "SessionStart"],
    kind: "remove-entry",
  },
];

/** Compose the setup command for the SessionStart hook (shared per-OS rules). */
export const composeSetupCommand = (
  setup: BinerConfig["setup"]
): Result<string | null> => composePosixCommand(setup, "claude setup");

export const claudeAdapter: EmitterAdapter = {
  activates: activatingSurfaces("claude"),
  plan(config): Result<readonly PlannedSurface[]> {
    const surfaces: PlannedSurface[] = [];

    const ops: JsonOp[] = [];
    if (config.share.link.length > 0) {
      ops.push({
        keyPath: ["worktree", "symlinkDirectories"],
        kind: "set",
        requiresOwnershipProof: true,
        value: [...config.share.link],
      });
    } else {
      ops.push({ keyPath: ["worktree", "symlinkDirectories"], kind: "remove" });
    }

    const command = composeSetupCommand(config.setup);
    if (!command.ok) {
      return command;
    }
    if (command.value === null) {
      ops.push({
        isManaged: isBinerSessionStartEntry,
        keyPath: ["hooks", "SessionStart"],
        kind: "remove-entry",
      });
    } else {
      ops.push({
        entry: {
          hooks: [
            {
              command: `${SETUP_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${command.value}`,
              statusMessage: "biner: running [setup]",
              type: "command",
            },
          ],
          matcher: "startup",
        },
        isManaged: isBinerSessionStartEntry,
        keyPath: ["hooks", "SessionStart"],
        kind: "ensure-entry",
      });
    }

    surfaces.push({
      claudeLinks: config.share.link.length > 0 ? [...config.share.link] : null,
      kind: "json-fields",
      ops,
      path: CLAUDE_SETTINGS_PATH,
      validateExisting: validateClaudeSettings,
    });

    return ok(surfaces);
  },
  retire: () => [
    {
      claudeLinks: null,
      kind: "json-fields",
      ops: settingsRetirementOps(),
      path: CLAUDE_SETTINGS_PATH,
      retirement: true,
      validateExisting: validateClaudeSettings,
    },
  ],
  target: "claude",
};
