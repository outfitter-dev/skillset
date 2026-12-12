import { z } from "zod";
/**
 * Cursor native worktree-setup adapter — compiles `[setup]` to
 * `.cursor/worktrees.json`, which Cursor executes when it creates a
 * worktree from the Agents window, the IDE (`/worktree`, `/best-of-n`),
 * or the Cursor CLI.
 *
 * - Commands compile into `setup-worktree-unix` through the shared POSIX
 *   composer; Windows worktrees receive no setup (honest gap — biner.toml
 *   has no verified Windows representation in v0.1).
 * - JSON allows no comments, so provenance rides in-band as the
 *   `: biner-setup` no-op prefix inside the compiled command (the Claude
 *   settings-hook pattern).
 * - NO teardown compilation: Cursor's worktree cleanup is machine-scoped
 *   garbage collection, not a per-worktree script.
 * - NO share compilation: Cursor has no native ignored-file copy or link
 *   surface (.worktreeinclude support is an open Cursor feature request).
 * - Coexistence: an unmarked worktrees.json is user-authored executable
 *   configuration — never overwritten, and adoption stays refuse-only
 *   (the bb setup-script precedent).
 */

import { activatingSurfaces } from "../capabilities";
import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import { EMITTER_FORMAT_VERSION } from "../emit/types";
import type { EmitterAdapter, PlannedSurface } from "../emit/types";
import {
  CURSOR_MANAGED_WORKTREES_KEY,
  CURSOR_WORKTREES_PATH,
  hasCursorWorktreesProvenance,
  SETUP_MARKER_PREFIX,
} from "../surfaces/native";
import { composePosixCommand } from "./os-command";

export { CURSOR_WORKTREES_PATH } from "../surfaces/native";

const managedCommand = (command: string): string =>
  `${SETUP_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${command}`;

const serializeWorktrees = (document: Record<string, unknown>): string =>
  `${JSON.stringify(document, null, 2)}\n`;

/** Canonical compiler-owned setup key, excluding all user-owned keys. */
export const managedCursorWorktreesContent = (
  content: string
): Result<string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return err(`${CURSOR_WORKTREES_PATH}: existing file is not parseable JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return ok("null");
  }
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  return ok(
    JSON.stringify([
      Object.hasOwn(record, CURSOR_MANAGED_WORKTREES_KEY),
      record[CURSOR_MANAGED_WORKTREES_KEY] ?? null,
    ])
  );
};

/**
 * Carry user-added keys (e.g. `setup-worktree-windows`) through managed
 * rewrites: biner owns only the managed key, so a whole-file regeneration
 * must re-serialize everything else losslessly — deterministic order:
 * managed key first, foreign keys sorted after. An unparseable existing
 * file refuses rather than guesses (layer 2 of the determinism contract).
 * The managed commands arrive from the planner directly, so the planned
 * bytes are never re-parsed.
 */
export const mergeForeignWorktreesContent = (
  existing: string,
  planned: string,
  managedCommands: readonly string[]
): Result<string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return err(
      `${CURSOR_WORKTREES_PATH}: existing file is not parseable JSON — biner cannot prove ` +
        "foreign content is preserved; refusing to rewrite it"
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return ok(planned);
  }
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  const merged: Record<string, unknown> = {
    [CURSOR_MANAGED_WORKTREES_KEY]: managedCommands,
  };
  for (const key of Object.keys(record)
    .filter((k) => k !== CURSOR_MANAGED_WORKTREES_KEY)
    .toSorted()) {
    merged[key] = record[key];
  }
  return ok(serializeWorktrees(merged));
};

const retirementSurface = (): PlannedSurface => ({
  hasManagedProvenance: hasCursorWorktreesProvenance,
  kind: "retire-file",
  path: CURSOR_WORKTREES_PATH,
});

export const cursorAdapter: EmitterAdapter = {
  activates: activatingSurfaces("cursor"),
  plan(config: BinerConfig): Result<readonly PlannedSurface[]> {
    const command = composePosixCommand(config.setup, "cursor setup");
    if (!command.ok) {
      return command;
    }
    if (command.value === null) {
      return ok([retirementSurface()]);
    }
    const managedCommands = [managedCommand(command.value)];
    return ok([
      {
        content: serializeWorktrees({
          [CURSOR_MANAGED_WORKTREES_KEY]: managedCommands,
        }),
        hasManagedProvenance: hasCursorWorktreesProvenance,
        kind: "file",
        managedContent: managedCursorWorktreesContent,
        // Merge applies only to files biner provably owns; a foreign file
        // falls through to the ownership layer's per-file refusal instead
        // of failing the whole compile.
        mergeExisting: (existing, planned) =>
          hasCursorWorktreesProvenance(existing)
            ? mergeForeignWorktreesContent(existing, planned, managedCommands)
            : ok(planned),
        path: CURSOR_WORKTREES_PATH,
      },
    ]);
  },
  retire: () => [retirementSurface()],
  target: "cursor",
};
