/**
 * Shared POSIX per-OS setup/teardown command composition.
 *
 * macOS/Linux variants compile to a `uname` switch inside the single POSIX
 * command string all current setup consumers use (each variant OVERRIDES the
 * default, matching the platforms' own per-OS semantics). Windows has no
 * verified native representation on any current target surface in v0.1 —
 * Claude and bb require POSIX shell commands, and no app-produced golden
 * fixture shows a per-OS shape for Codex environment.toml — so [*.windows]
 * refuses rather than emitting something that silently never runs.
 */

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import type { OsCommands } from "../config/schema";

export interface OsCommandSet {
  readonly run: readonly string[];
  readonly macos?: OsCommands;
  readonly linux?: OsCommands;
  readonly windows?: OsCommands;
}

const composeList = (
  commands: readonly string[],
  forceGroup = false
): string => {
  if (commands.length === 1 && !forceGroup) {
    return commands[0] ?? "";
  }
  const blocks = commands.map((command) => `{\n:\n${command}\n}`);
  const stopOnFailure =
    '\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n';
  return blocks.join(stopOnFailure);
};

export const composePosixCommand = (
  commands: OsCommandSet,
  context: string
): Result<string | null> => {
  if (commands.windows !== undefined) {
    return err(
      `${context}: [${context.includes("teardown") ? "teardown" : "setup"}.windows] has no ` +
        `verified native representation in v0.1 — remove the table or drop this target.`
    );
  }
  const hasOsVariant =
    commands.macos !== undefined || commands.linux !== undefined;
  const base = composeList(commands.run, hasOsVariant);
  if (!hasOsVariant) {
    return ok(base.length > 0 ? base : null);
  }
  const fallback = base.length > 0 ? base : ":";
  const darwin =
    commands.macos === undefined
      ? fallback
      : composeList(commands.macos.run, true);
  const linux =
    commands.linux === undefined
      ? fallback
      : composeList(commands.linux.run, true);
  // Run brace groups outside shell conditions so authored set -e keeps working.
  // Groups preserve shell variables and working-directory changes between commands.
  // A trailing background operator, semicolon, or nested case therefore
  // cannot consume the separator added by this composition layer.
  return ok(
    `case "$(uname -s)" in Darwin) ${darwin} ;; Linux) ${linux} ;; *) ${fallback} ;; esac`
  );
};
