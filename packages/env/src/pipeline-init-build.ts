import { bbAdapter } from "./adapters/bb";
import { claudeLinkDirectories } from "./adapters/claude-existing";
import { claudeAdapter } from "./adapters/claude";
import { codexAdapter } from "./adapters/codex";
import { cursorAdapter } from "./adapters/cursor";
import { t3codeAdapter } from "./adapters/t3code";
import { capability } from "./capabilities";
import { err, ok } from "./config/result";
import type { Result } from "./config/result";
import { parseBinerConfig, TARGETS } from "./config/schema";
import type { Target } from "./config/schema";
import { discoverSurfaces } from "./discovery";
import { compileProjection, planWrites } from "./emit/project";
import { readRepoFileResult } from "./pipeline-io";
import {
  adoptEnvironment,
  CODEX_ENV_PATH,
  proveEnvironmentRoundTrip,
} from "./surfaces/codex-environment";
import {
  BB_SETUP_PATH,
  CURSOR_WORKTREES_PATH,
  T3_PROJECT_PATH,
} from "./surfaces/native";
import {
  parseWorktreeincludePatterns,
  proveWorktreeincludeAdoption,
  SURFACE_COMPILERS,
  WORKTREEINCLUDE_PATH,
  WORKTREEINCLUDE_SURFACE_ID,
} from "./surfaces/worktreeinclude";

const ADAPTERS = [
  claudeAdapter,
  codexAdapter,
  bbAdapter,
  cursorAdapter,
  t3codeAdapter,
];
export interface InitOptions {
  /** Explicit selection — discovery suggests, the user decides. */
  readonly targets: readonly Target[];
  /** Explicit opt-in to importing existing surfaces into biner.toml. */
  readonly adopt: boolean;
  readonly codexName?: string;
}

export interface InitResult {
  readonly binerToml: string;
  readonly adopted: readonly string[];
}

/**
 * `init`: create biner.toml. Adoption imports existing surfaces only with
 * explicit opt-in, and only when the round-trip is proven lossless BEFORE
 * anything is written. Import and apply are separate steps — init never
 * touches the native surfaces.
 */
// oxlint-disable-next-line complexity -- retain Biner's lossless adoption checks in their original order
export const buildInit = (
  repoRoot: string,
  opts: InitOptions
): Result<InitResult> => {
  const sourceRead = readRepoFileResult(repoRoot, "biner.toml");
  if (!sourceRead.ok) {
    return sourceRead;
  }
  if (sourceRead.value !== null) {
    return err(
      "biner.toml already exists — edit it directly, or remove it to re-init"
    );
  }
  if (opts.targets.length === 0) {
    return err(
      "init requires an explicit target selection (discovery suggests; it never decides). " +
        `Pass --targets ${TARGETS.join(",")}.`
    );
  }

  const discovered = discoverSurfaces(repoRoot);
  if (discovered.errors.length > 0) {
    return { errors: discovered.errors, ok: false };
  }
  if (
    opts.adopt &&
    opts.targets.includes("bb") &&
    discovered.bbSetup !== null
  ) {
    return err(
      `${BB_SETUP_PATH} cannot prove a lossless import — refusing without writing anything.`
    );
  }
  // Cursor worktree setup commands are executable configuration, exactly
  // like bb's setup script: adoption is refuse-only.
  if (
    opts.adopt &&
    opts.targets.includes("cursor") &&
    discovered.cursorWorktrees !== null
  ) {
    return err(
      `${CURSOR_WORKTREES_PATH} cannot prove a lossless import — refusing without writing anything.`
    );
  }
  if (
    opts.adopt &&
    opts.targets.includes("t3code") &&
    discovered.t3Project !== null
  ) {
    return err(
      `${T3_PROJECT_PATH} cannot prove a lossless import — refusing without writing anything.`
    );
  }
  if (
    opts.adopt &&
    opts.targets.includes("claude") &&
    discovered.claudeSettings !== null
  ) {
    const links = claudeLinkDirectories(discovered.claudeSettings);
    if (!links.ok) {
      return links;
    }
    if (links.value !== null && links.value.length > 0) {
      return err(
        "Claude symlinkDirectories require explicit import; refusing to create configuration that omits existing links"
      );
    }
  }
  const adopted: string[] = [];
  const lines: string[] = [
    "version = 1",
    `targets = [${opts.targets.map((t) => JSON.stringify(t)).join(", ")}]`,
  ];

  let setupRun: readonly string[] = [];
  let teardownRun: readonly string[] = [];
  let copy: readonly string[] = [];
  let { codexName } = opts;

  if (opts.adopt) {
    if (
      opts.targets.includes("codex") &&
      discovered.codexEnvironment !== null
    ) {
      // [[actions]] are app content, not compiled from biner.toml — the
      // emitter's shared-file merge carries them through rewrites, so they
      // do not block adoption.
      const adoption = adoptEnvironment(discovered.codexEnvironment);
      if (!adoption.ok) {
        return adoption;
      }
      ({ setupRun, teardownRun } = adoption.value);
      if (codexName === undefined && adoption.value.name !== null) {
        codexName = adoption.value.name;
      }
      adopted.push(CODEX_ENV_PATH);
    }
    // .worktreeinclude is one shared surface: any selected consumer whose
    // share.copy capability activates it adopts the SAME portable patterns,
    // imported once regardless of how many consumers are selected.
    const consumesWorktreeinclude = opts.targets.some(
      (target) =>
        capability(target, "share.copy").activatingSurface ===
        WORKTREEINCLUDE_SURFACE_ID
    );
    if (consumesWorktreeinclude && discovered.worktreeinclude !== null) {
      copy = parseWorktreeincludePatterns(discovered.worktreeinclude);
      adopted.push(WORKTREEINCLUDE_PATH);
    }
  }

  if (setupRun.length > 0) {
    lines.push(
      "",
      "[setup]",
      `run = [${setupRun.map((c) => JSON.stringify(c)).join(", ")}]`
    );
  }
  if (teardownRun.length > 0) {
    lines.push(
      "",
      "[teardown]",
      `run = [${teardownRun.map((c) => JSON.stringify(c)).join(", ")}]`
    );
  }
  if (copy.length > 0) {
    lines.push(
      "",
      "[share]",
      `copy = [${copy.map((c) => JSON.stringify(c)).join(", ")}]`
    );
  }
  if (opts.targets.includes("codex") && codexName !== undefined) {
    lines.push("", "[codex]", `name = ${JSON.stringify(codexName)}`);
  }
  const binerToml = `${lines.join("\n")}\n`;

  // Validate + prove the round-trip BEFORE writing anything.
  const config = parseBinerConfig(binerToml);
  if (!config.ok) {
    return config;
  }
  const projection = compileProjection(
    config.value,
    ADAPTERS,
    binerToml,
    SURFACE_COMPILERS
  );
  if (!projection.ok) {
    return projection;
  }

  if (
    adopted.includes(CODEX_ENV_PATH) &&
    discovered.codexEnvironment !== null
  ) {
    const surface = projection.value.surfaces.find(
      (s) => s.path === CODEX_ENV_PATH
    );
    if (surface?.kind !== "file") {
      return err(
        "adoption round-trip failed: codex surface missing from projection"
      );
    }
    const carryProof = planWrites(
      { ...projection.value, surfaces: [surface] },
      (path) => (path === CODEX_ENV_PATH ? discovered.codexEnvironment : null)
    );
    if (!carryProof.ok) {
      return carryProof;
    }
    const [carried] = carryProof.value;
    if (carried === undefined) {
      return err(
        "adoption round-trip failed: codex shared-file proof produced no surface"
      );
    }
    const proof = proveEnvironmentRoundTrip(
      discovered.codexEnvironment,
      carried.content
    );
    if (!proof.ok) {
      return proof;
    }
  }
  if (
    adopted.includes(WORKTREEINCLUDE_PATH) &&
    discovered.worktreeinclude !== null
  ) {
    const surface = projection.value.surfaces.find(
      (s) => s.path === WORKTREEINCLUDE_PATH
    );
    if (surface?.kind !== "file") {
      return err(
        "adoption round-trip failed: .worktreeinclude surface missing from projection"
      );
    }
    const proof = proveWorktreeincludeAdoption(
      discovered.worktreeinclude,
      surface.content
    );
    if (!proof.ok) {
      return proof;
    }
  }

  return ok({ adopted, binerToml });
};
