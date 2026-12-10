/**
 * `init` discovery — observed native surfaces, classified but never
 * deciding. Discovery reports what exists, its ownership/shape, and which
 * consumers COULD use it; selecting targets remains an explicit user
 * decision, and adoption is a separate, explicitly requested conversion.
 *
 * This module must stay independent of consumer adapter modules: surface
 * identity and consumer hints come from the native-surface inventory and
 * capability facts.
 */

import { readFileSync } from "node:fs";

import { resolveContained } from "./config/paths";
import { CODEX_ENV_PATH } from "./surfaces/codex-environment";
import {
  BB_SETUP_PATH,
  CLAUDE_SETTINGS_PATH,
  CURSOR_WORKTREES_PATH,
  NATIVE_SURFACES,
  possibleConsumersFor,
  T3_PROJECT_PATH,
} from "./surfaces/native";
import type { PossibleConsumer, SurfaceShape } from "./surfaces/native";
import { WORKTREEINCLUDE_PATH } from "./surfaces/worktreeinclude";

/** One native surface as observed in the repository. */
export interface ObservedSurface {
  readonly id: string;
  readonly path: string;
  readonly observed: boolean;
  /** Ownership/shape classification; null when the surface is absent. */
  readonly shape: SurfaceShape | null;
  /** Consumer hints from capability facts — never a target selection. */
  readonly possibleConsumers: readonly PossibleConsumer[];
}

export interface DiscoveredSurfaces {
  readonly surfaces: readonly ObservedSurface[];
  readonly bbSetup: string | null;
  readonly worktreeinclude: string | null;
  readonly claudeSettings: string | null;
  readonly codexEnvironment: string | null;
  readonly codexAppOwned: boolean;
  readonly cursorWorktrees: string | null;
  readonly t3Project: string | null;
  readonly errors: readonly string[];
}

const readSurface = (
  repoRoot: string,
  path: string,
  errors: string[]
): string | null => {
  const resolved = resolveContained(repoRoot, path);
  if (!resolved.ok) {
    errors.push(...resolved.errors);
    return null;
  }
  try {
    return readFileSync(resolved.value, "utf-8");
  } catch (error) {
    const code =
      error instanceof Error && "code" in error
        ? String(error.code)
        : undefined;
    if (code !== "ENOENT") {
      const detail =
        error instanceof Error
          ? error.message
          : `unknown error: ${String(error)}`;
      errors.push(`${path}: read failed (${detail})`);
    }
    return null;
  }
};

/** `init` discovery: existing native surfaces are observed facts; they never select targets. */
export const discoverSurfaces = (repoRoot: string): DiscoveredSurfaces => {
  const errors: string[] = [];
  const contentByPath = new Map<string, string | null>();
  const surfaces: ObservedSurface[] = [];
  for (const identity of NATIVE_SURFACES) {
    const content = readSurface(repoRoot, identity.path, errors);
    contentByPath.set(identity.path, content);
    surfaces.push({
      id: identity.id,
      observed: content !== null,
      path: identity.path,
      possibleConsumers: possibleConsumersFor(identity),
      shape: content === null ? null : identity.classify(content),
    });
  }
  const codexEnvironment = contentByPath.get(CODEX_ENV_PATH) ?? null;
  return {
    bbSetup: contentByPath.get(BB_SETUP_PATH) ?? null,
    claudeSettings: contentByPath.get(CLAUDE_SETTINGS_PATH) ?? null,
    codexAppOwned:
      surfaces.find((surface) => surface.path === CODEX_ENV_PATH)?.shape ===
      "app-owned",
    codexEnvironment,
    cursorWorktrees: contentByPath.get(CURSOR_WORKTREES_PATH) ?? null,
    errors,
    surfaces,
    t3Project: contentByPath.get(T3_PROJECT_PATH) ?? null,
    worktreeinclude: contentByPath.get(WORKTREEINCLUDE_PATH) ?? null,
  };
};
