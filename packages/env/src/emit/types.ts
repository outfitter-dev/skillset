/**
 * Emitter core types — the determinism contract's three layers:
 *
 * 1. MANAGED PROJECTION — deterministic from `biner.toml` + the pinned
 *    EMITTER_FORMAT_VERSION. Pure data; no filesystem, no environment.
 * 2. SHARED-FILE RESULT — deterministic from the managed projection + the
 *    committed pre-existing file (foreign fields preserved exactly). NOT a
 *    pure function of `biner.toml` alone, and the contract says so.
 * 3. XDG STATE — may influence classification/refusal diagnostics; must
 *    NEVER change emitted bytes.
 */

import type { Result } from "../config/result";
import type { BinerConfig, Target } from "../config/schema";

/**
 * The emitter-format version is part of the reproducibility contract: the
 * same `biner.toml` + the same format version → byte-identical managed
 * projections, across releases that share the version. Bump it whenever
 * emitted bytes would change for an unchanged config.
 */
export const EMITTER_FORMAT_VERSION = 4;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A field-level operation on a shared JSON file. */
export type JsonOp =
  | {
      /** biner owns this key path wholesale; everything else is foreign. */
      readonly kind: "set";
      /** Replacing an existing differing value requires recorded ownership. */
      readonly requiresOwnershipProof?: boolean;
      readonly keyPath: readonly (string | number)[];
      readonly value: JsonValue;
    }
  | {
      /**
       * biner owns exactly the entries of the array at `keyPath` that
       * `isManaged` recognizes; foreign entries are preserved untouched.
       * Exactly one managed entry may exist after apply.
       */
      readonly kind: "ensure-entry";
      readonly keyPath: readonly (string | number)[];
      readonly isManaged: (entry: JsonValue) => boolean;
      readonly entry: JsonValue;
    }
  | {
      /** Remove a previously managed key only when ownership is proven. */
      readonly kind: "remove";
      readonly keyPath: readonly (string | number)[];
    }
  | {
      /** Remove the one entry recognized as managed; foreign entries remain. */
      readonly kind: "remove-entry";
      readonly keyPath: readonly (string | number)[];
      readonly isManaged: (entry: JsonValue) => boolean;
    };

/** One planned native surface, before it meets the filesystem. */
export type PlannedSurface =
  | {
      /** Whole file owned by biner (biner-created formats only). */
      readonly kind: "file";
      readonly path: string;
      readonly content: string;
      /** False for neutralization-only surfaces that should not create a file. */
      readonly createWhenMissing?: boolean;
      /**
       * Target-specific recognition of unmarked foreign content at this
       * path: "respect" leaves the file untouched (e.g. an app-owned Codex
       * environment); "refuse" stops apply. The POLICY decision stays in
       * the ownership layer — adapters only supply recognition. Default
       * when absent: refuse.
       */
      readonly classifyForeign?: (content: string) => "respect" | "refuse";
      /**
       * Shared-file layer for whole-file formats: fold foreign content the
       * adapter knows how to carry (e.g. app-added Codex [[actions]]) into
       * the planned bytes. Deterministic from (existing, planned) — layer 2
       * of the determinism contract, same as JSON field merges.
       */
      readonly mergeExisting?: (
        existing: string,
        planned: string
      ) => Result<string>;
      /**
       * Return only the bytes or canonical data this compiler owns inside a
       * shared whole-file format. Local history fingerprints this projection
       * so foreign edits can ride along while managed hand edits refuse.
       */
      readonly managedContent?: (content: string) => Result<string>;
      /**
       * In-band ownership proof for whole-file formats that cannot carry a
       * provenance comment line (e.g. JSON): recognizes biner-managed
       * content so drift can prove updates without local history.
       */
      readonly hasManagedProvenance?: (content: string) => boolean;
    }
  | {
      /** Shared file with field-level ownership (e.g. settings.json). */
      readonly kind: "json-fields";
      readonly path: string;
      readonly ops: readonly JsonOp[];
      readonly claudeLinks?: readonly string[] | null;
      readonly validateExisting?: (content: string) => Result<null>;
      /** True when the target itself is no longer selected. */
      readonly retirement?: boolean;
      /** In-band proof for destructive removals on a fresh machine. */
      readonly hasManagedProvenance?: (content: string) => boolean;
    }
  | {
      /** A formerly managed whole file that must be reconciled manually. */
      readonly kind: "retire-file";
      readonly path: string;
      readonly hasManagedProvenance?: (content: string) => boolean;
    };

/** A target adapter compiles config into planned surfaces. Pure. */
export interface EmitterAdapter {
  readonly target: Target;
  /** Consumer-neutral native surfaces this target can consume. */
  readonly activates?: readonly SurfaceId[];
  plan: (
    config: BinerConfig,
    ctx: ProjectionContext
  ) => Result<readonly PlannedSurface[]>;
  /** Deterministic cleanup projection when this target is not selected. */
  retire?: (ctx: ProjectionContext) => readonly PlannedSurface[];
}

export type SurfaceId = string;

/** One compiler owns the complete lifecycle for one native surface. */
export interface NativeSurfaceCompiler {
  readonly id: SurfaceId;
  plan: (
    config: BinerConfig,
    ctx: ProjectionContext
  ) => Result<readonly PlannedSurface[]>;
  retire: (ctx: ProjectionContext) => readonly PlannedSurface[];
}

export interface ProjectionContext {
  /** SHA-256 hex of the committed biner.toml bytes (provenance input hash). */
  readonly inputHash: string;
}

/** The managed projection: every planned surface across selected targets. */
export interface ManagedProjection {
  readonly emitterFormatVersion: number;
  readonly inputHash: string;
  readonly surfaces: readonly PlannedSurface[];
  /**
   * Paths owned by targets this run does not manage. Apply leaves them alone
   * and carries their ownership history forward unchanged.
   */
  readonly preservedPaths?: readonly string[];
}
