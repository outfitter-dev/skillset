import { z } from "zod";
/**
 * Native-surface identity: the consumer-neutral inventory behind discovery.
 * A native surface is one observed path with an ownership/shape
 * classification; the consumers that COULD use it are derived from
 * capability facts, never asserted by the file itself. Observing a surface
 * proves nothing about which consumer created or executed it — target
 * selection stays an explicit user decision.
 */

import { CAPABILITY_FACTS } from "../capabilities";
import type { Target } from "../config/schema";
import { hasProvenanceMarker } from "../emit/provenance";
import { CODEX_ENV_PATH, isAppOwnedEnvironment } from "./codex-environment";
import {
  WORKTREEINCLUDE_PATH,
  WORKTREEINCLUDE_SURFACE_ID,
} from "./worktreeinclude";

export const BB_SETUP_PATH = ".bb-env-setup.sh";
export const CLAUDE_SETTINGS_PATH = ".claude/settings.json";
export const CURSOR_WORKTREES_PATH = ".cursor/worktrees.json";

/**
 * In-band provenance for the places JSON allows no comments: the compiled
 * shell command itself (Claude settings hooks, Cursor worktrees.json).
 * `:` is the POSIX no-op, so the marker costs nothing at runtime and
 * survives round-trips through the consumers' own tooling.
 */
export const SETUP_MARKER_PREFIX = ": biner-setup";

/** The one key biner owns inside `.cursor/worktrees.json`. */
export const CURSOR_MANAGED_WORKTREES_KEY = "setup-worktree-unix";

/**
 * Biner owns `.cursor/worktrees.json` only when the marker leads a command
 * INSIDE the managed key — a marker string pasted into a user-owned key
 * (e.g. `setup-worktree-windows`) must not grant write ownership.
 */
export const hasCursorWorktreesProvenance = (content: string): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const managed = z.record(z.string(), z.unknown()).parse(parsed)[
    CURSOR_MANAGED_WORKTREES_KEY
  ];
  return (
    Array.isArray(managed) &&
    managed.some(
      (entry) =>
        typeof entry === "string" && entry.startsWith(`${SETUP_MARKER_PREFIX} `)
    )
  );
};

/** Ownership/shape of an observed native surface — a fact, not a claim. */
export type SurfaceShape = "biner-managed" | "app-owned" | "unmanaged";

/** A consumer HINT derived from capability facts — never a selection. */
export interface PossibleConsumer {
  readonly target: Target;
  readonly lifecycleScope: string;
}

export interface NativeSurfaceIdentity {
  readonly id: string;
  readonly path: string;
  /**
   * The key capability facts use in `activatingSurface` for this surface
   * (the shared worktreeinclude surface is keyed by id, target-native
   * surfaces by path).
   */
  readonly activationKey: string;
  readonly classify: (content: string) => SurfaceShape;
}

const markerShape = (content: string): SurfaceShape =>
  hasProvenanceMarker(content) ? "biner-managed" : "unmanaged";

export const NATIVE_SURFACES: readonly NativeSurfaceIdentity[] = [
  {
    activationKey: BB_SETUP_PATH,
    classify: markerShape,
    id: "bb-setup",
    path: BB_SETUP_PATH,
  },
  {
    activationKey: WORKTREEINCLUDE_SURFACE_ID,
    classify: markerShape,
    id: WORKTREEINCLUDE_SURFACE_ID,
    path: WORKTREEINCLUDE_PATH,
  },
  {
    activationKey: CLAUDE_SETTINGS_PATH,
    classify: (content) =>
      content.includes(`${SETUP_MARKER_PREFIX} `)
        ? "biner-managed"
        : "unmanaged",
    id: "claude-settings",
    path: CLAUDE_SETTINGS_PATH,
  },
  {
    activationKey: CODEX_ENV_PATH,
    classify: (content) => {
      if (hasProvenanceMarker(content)) {
        return "biner-managed";
      }
      return isAppOwnedEnvironment(content) ? "app-owned" : "unmanaged";
    },
    id: "codex-environment",
    path: CODEX_ENV_PATH,
  },
  {
    activationKey: CURSOR_WORKTREES_PATH,
    classify: (content) =>
      hasCursorWorktreesProvenance(content) ? "biner-managed" : "unmanaged",
    id: "cursor-worktrees",
    path: CURSOR_WORKTREES_PATH,
  },
];

/**
 * The consumers that could use a surface, with their lifecycle scope,
 * derived from capability facts. One entry per target — the first fact
 * activating the surface supplies the scope.
 */
export const possibleConsumersFor = (
  surface: NativeSurfaceIdentity
): readonly PossibleConsumer[] => {
  const byTarget = new Map<Target, PossibleConsumer>();
  for (const fact of CAPABILITY_FACTS) {
    if (
      fact.activatingSurface === surface.activationKey &&
      !byTarget.has(fact.target)
    ) {
      byTarget.set(fact.target, {
        lifecycleScope: fact.platformBoundary,
        target: fact.target,
      });
    }
  }
  return [...byTarget.values()];
};
