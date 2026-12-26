/**
 * Projection assembly and write planning.
 *
 * `compileProjection` is a pure function of (config, adapters, biner.toml
 * source) — layer 1 of the determinism contract. `planWrites` folds in the
 * committed pre-existing files — layer 2. Neither touches XDG state, the
 * environment, or the clock; the filesystem enters only through the injected
 * `readFile`.
 */

import { ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig, Target } from "../config/schema";
import { planJsonWrite } from "./project-json";
import { hasProvenanceMarker, inputHash } from "./provenance";
import { EMITTER_FORMAT_VERSION } from "./types";
import type {
  EmitterAdapter,
  ManagedProjection,
  NativeSurfaceCompiler,
  PlannedSurface,
} from "./types";

/** Compile config through the adapters for its selected targets. */
// oxlint-disable-next-line complexity -- preserve the verified Biner compatibility branches
export const compileProjection = (
  config: BinerConfig,
  adapters: readonly EmitterAdapter[],
  binerTomlSource: string,
  surfaceCompilers: readonly NativeSurfaceCompiler[] = [],
  managedTargets?: readonly Target[]
): Result<ManagedProjection> => {
  // Without a managed list every registered target may be retired.
  const manages = (target: Target): boolean =>
    managedTargets === undefined || managedTargets.includes(target);
  const hash = inputHash(binerTomlSource);
  const byTarget = new Map(adapters.map((a) => [a.target, a]));
  const surfaces: PlannedSurface[] = [];
  const errors: string[] = [];
  const seenPaths = new Map<string, string>();
  const compilerIds = new Set<string>();
  for (const compiler of surfaceCompilers) {
    if (compilerIds.has(compiler.id)) {
      errors.push(`surface:${compiler.id} is registered more than once`);
    }
    compilerIds.add(compiler.id);
  }

  // Shared surfaces that an unmanaged, unselected target would activate stay
  // with that target's owner, so they are never retired here.
  const unmanagedSurfaceIds = new Set<string>();
  for (const adapter of adapters) {
    if (!config.targets.includes(adapter.target) && !manages(adapter.target)) {
      for (const id of adapter.activates ?? []) {
        unmanagedSurfaceIds.add(id);
      }
    }
  }

  const activeSurfaceIds = new Set<string>();
  for (const target of config.targets) {
    for (const id of byTarget.get(target)?.activates ?? []) {
      if (!compilerIds.has(id)) {
        errors.push(
          `target:${target} activates unregistered surface:${id} — refusing projection`
        );
      }
      activeSurfaceIds.add(id);
    }
  }

  // Registry mistakes must fail before any compiler can plan retirement.
  if (errors.length > 0) {
    return { errors, ok: false };
  }

  const collect = (owner: string, planned: readonly PlannedSurface[]): void => {
    for (const surface of planned) {
      const previous = seenPaths.get(surface.path);
      if (previous !== undefined) {
        errors.push(
          `${previous} and ${owner} both claim ${surface.path} — ownership conflict`
        );
        continue;
      }
      seenPaths.set(surface.path, owner);
      surfaces.push(surface);
    }
  };

  // Paths an unmanaged target owns keep their ownership history on apply.
  const preservedPaths = new Set<string>();
  const preserve = (planned: readonly PlannedSurface[]): void => {
    for (const surface of planned) {
      preservedPaths.add(surface.path);
    }
  };

  for (const compiler of surfaceCompilers) {
    const owner = `surface:${compiler.id}`;
    const shared = unmanagedSurfaceIds.has(compiler.id);
    if (shared) {
      preserve(compiler.retire({ inputHash: hash }));
    }
    if (!activeSurfaceIds.has(compiler.id)) {
      if (!shared) {
        collect(owner, compiler.retire({ inputHash: hash }));
      }
      continue;
    }
    const planned = compiler.plan(config, { inputHash: hash });
    if (!planned.ok) {
      errors.push(...planned.errors);
      continue;
    }
    // A surface an unmanaged target still uses is never retired here.
    collect(
      owner,
      shared
        ? planned.value.filter((surface) => surface.kind !== "retire-file")
        : planned.value
    );
  }

  for (const target of config.targets) {
    const adapter = byTarget.get(target);
    if (adapter === undefined) {
      errors.push(`no emitter adapter available for target "${target}"`);
      continue;
    }
    const planned = adapter.plan(config, { inputHash: hash });
    if (!planned.ok) {
      errors.push(...planned.errors);
      continue;
    }
    collect(`target:${target}`, planned.value);
  }

  for (const adapter of adapters) {
    if (config.targets.includes(adapter.target)) {
      continue;
    }
    const retired = adapter.retire?.({ inputHash: hash }) ?? [];
    if (manages(adapter.target)) {
      collect(`target:${adapter.target}`, retired);
    } else {
      preserve(retired);
    }
  }

  if (errors.length > 0) {
    return { errors, ok: false };
  }
  return ok({
    emitterFormatVersion: EMITTER_FORMAT_VERSION,
    inputHash: hash,
    ...(preservedPaths.size === 0
      ? {}
      : { preservedPaths: [...preservedPaths].sort() }),
    surfaces,
  });
};

/** One surface resolved against the committed pre-existing file. */
export interface ResolvedWrite {
  readonly path: string;
  /** The exact bytes the surface should contain after apply. */
  readonly content: string;
  /** The committed pre-existing text, or null when the file is absent. */
  readonly existing: string | null;
  /** Whether apply would change the file. */
  readonly changed: boolean;
  /** Whole-file surfaces are biner-owned formats; json-fields share ownership. */
  readonly kind: "file" | "json-fields";
  /** Adapter-supplied recognition of unmarked foreign content (whole files). */
  readonly classifyForeign?: (content: string) => "respect" | "refuse";
  readonly claudeLinks?: readonly string[] | null;
  /** Destructive shared-field cleanup needs state or in-band proof. */
  readonly requiresOwnershipProof?: boolean;
  /** This write reconciles a target that is no longer selected. */
  readonly retirement?: boolean;
  /** Target-specific in-band proof for managed shared/retired content. */
  readonly hasManagedProvenance?: (content: string) => boolean;
  /** The surface merges foreign content from the existing file into its output. */
  readonly mergesForeignContent?: true;
  /** Canonical managed-only content before and after this planned write. */
  readonly managedContent?: {
    readonly desired: string;
    readonly existing: string | null;
  };
}

type ManagedContent = NonNullable<ResolvedWrite["managedContent"]>;

const resolveManagedContent = (
  surface: Extract<PlannedSurface, { readonly kind: "file" }>,
  existing: string | null,
  desiredContent: string
): Result<ManagedContent | null> => {
  if (surface.managedContent === undefined) {
    return ok(null);
  }
  const desired = surface.managedContent(desiredContent);
  if (!desired.ok) {
    return desired;
  }
  if (existing === null) {
    return ok({ desired: desired.value, existing: null });
  }
  const previous = surface.managedContent(existing);
  if (previous.ok) {
    return ok({ desired: desired.value, existing: previous.value });
  }
  const managed =
    hasProvenanceMarker(existing) ||
    surface.hasManagedProvenance?.(existing) === true;
  return managed ? previous : ok({ desired: desired.value, existing: null });
};

/**
 * Fold the projection over the working tree (layer 2: shared-file results).
 * `readFile` returns the current text of a repo-relative path or null.
 */
export const planWrites = (
  projection: ManagedProjection,
  readFile: (path: string) => string | null
): Result<readonly ResolvedWrite[]> => {
  const writes: ResolvedWrite[] = [];
  const errors: string[] = [];

  for (const surface of projection.surfaces) {
    const existing = readFile(surface.path);
    if (surface.kind === "retire-file") {
      if (existing === null) {
        continue;
      }
      writes.push({
        changed: true,
        content: "",
        existing,
        kind: "file",
        path: surface.path,
        retirement: true,
        ...(surface.hasManagedProvenance
          ? { hasManagedProvenance: surface.hasManagedProvenance }
          : {}),
      });
    } else if (surface.kind === "file") {
      if (existing === null && surface.createWhenMissing === false) {
        continue;
      }
      let { content } = surface;
      if (existing !== null && surface.mergeExisting !== undefined) {
        const merged = surface.mergeExisting(existing, surface.content);
        if (!merged.ok) {
          errors.push(...merged.errors);
          continue;
        }
        content = merged.value;
      }
      const managedContent = resolveManagedContent(surface, existing, content);
      if (!managedContent.ok) {
        errors.push(...managedContent.errors);
        continue;
      }
      writes.push({
        changed: existing !== content,
        content,
        existing,
        kind: surface.kind,
        path: surface.path,
        ...(surface.mergeExisting === undefined
          ? {}
          : { mergesForeignContent: true as const }),
        ...(managedContent.value === null
          ? {}
          : { managedContent: managedContent.value }),
        ...(surface.classifyForeign
          ? { classifyForeign: surface.classifyForeign }
          : {}),
        ...(surface.hasManagedProvenance
          ? { hasManagedProvenance: surface.hasManagedProvenance }
          : {}),
      });
    } else {
      const planned = planJsonWrite(surface, existing);
      if (!planned.ok) {
        errors.push(...planned.errors);
        continue;
      }
      if (planned.value !== null) {
        writes.push(planned.value);
      }
    }
  }

  if (errors.length > 0) {
    return { errors, ok: false };
  }
  return ok(writes);
};
