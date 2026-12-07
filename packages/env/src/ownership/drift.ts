/**
 * Recompute-first drift classification.
 *
 * Expected output is recomputed from committed `biner.toml` (no lock file)
 * and diffed against the working tree. XDG state — when present — upgrades
 * classification from "conservative refusal" to "provably stale, safe to
 * rewrite". State influences ONLY classification and messages, never the
 * bytes that would be written.
 */

import { claudeLinkDirectories } from "../adapters/claude-existing";
import type { ResolvedWrite } from "../emit/project";
import { hasProvenanceMarker } from "../emit/provenance";
import { contentHash } from "./state";
import type { FileRecord, StateManifest } from "./state";

export type DriftStatus =
  | { readonly kind: "unchanged" }
  | { readonly kind: "create" }
  | {
      readonly kind: "update-managed";
      readonly reason: "provenance-marker" | "state-history" | "shared-fields";
    }
  | {
      /**
       * Recognized foreign owner (e.g. an app-owned Codex environment):
       * respected by default — never written, not an error.
       */
      readonly kind: "respect-foreign";
    }
  | { readonly kind: "refuse-foreign"; readonly diff: string };

export interface FileReport {
  readonly path: string;
  readonly status: DriftStatus;
}

export interface DriftReport {
  readonly files: readonly FileReport[];
  /** True when any file needs writing (create or update). */
  readonly dirty: boolean;
  /** Refusal messages; apply must stop when non-empty. */
  readonly refusals: readonly string[];
}

/**
 * A small deterministic line diff (found vs expected) for refusal and
 * drift messages — bounded, no timestamps, no colors.
 */
export const renderDiff = (
  actual: string,
  expected: string,
  maxLines = 20
): string => {
  const a = actual.split("\n");
  const b = expected.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    head += 1;
  }
  let tailA = a.length - 1;
  let tailB = b.length - 1;
  while (tailA >= head && tailB >= head && a[tailA] === b[tailB]) {
    tailA -= 1;
    tailB -= 1;
  }
  const lines: string[] = [];
  for (const line of a.slice(head, tailA + 1)) {
    lines.push(`- ${line}`);
  }
  for (const line of b.slice(head, tailB + 1)) {
    lines.push(`+ ${line}`);
  }
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines) {
    shown.push(`… ${lines.length - maxLines} more differing lines`);
  }
  return shown.join("\n");
};

const currentLinks = (write: ResolvedWrite) => {
  if (write.path !== ".claude/settings.json" || write.existing === null) {
    return null;
  }
  const links = claudeLinkDirectories(write.existing);
  return links.ok ? links.value : null;
};

const matchesHistory = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): boolean => {
  if (write.path === ".claude/settings.json" && write.requiresOwnershipProof) {
    return (
      record?.kind === "json-fields" &&
      Array.isArray(record.claudeLinks) &&
      JSON.stringify(record.claudeLinks) === JSON.stringify(currentLinks(write))
    );
  }
  return (
    write.existing !== null &&
    record?.kind === write.kind &&
    record.lastEmittedHash === contentHash(write.existing)
  );
};

const retiredClaudeLinks = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): boolean =>
  write.retirement === true &&
  record !== undefined &&
  record.claudeLinks !== null &&
  (currentLinks(write)?.length ?? 0) > 0;

/** Classify resolved writes against optional local history. */
// oxlint-disable-next-line complexity -- retain the proven ownership decision order from Biner
export const classifyWrites = (
  writes: readonly ResolvedWrite[],
  state: StateManifest | null
): DriftReport => {
  const files: FileReport[] = [];
  const refusals: string[] = [];

  for (const write of writes) {
    let status: DriftStatus;
    const stateRecord = state?.files[write.path];
    const stateMatches = matchesHistory(write, stateRecord);
    const markerMatches =
      write.existing !== null &&
      ((write.kind === "file" && hasProvenanceMarker(write.existing)) ||
        write.hasManagedProvenance?.(write.existing) === true);

    if (retiredClaudeLinks(write, stateRecord)) {
      status = { diff: "", kind: "refuse-foreign" };
      refusals.push(
        ".claude/settings.json: retired Claude links have unresolved field ownership; review and reconcile managed links before applying the new targets."
      );
    } else if (
      write.retirement &&
      write.kind === "file" &&
      write.existing !== null
    ) {
      status = { diff: "", kind: "refuse-foreign" };
      if (markerMatches || stateMatches) {
        refusals.push(
          `${write.path}: biner no longer projects this whole-file surface. ` +
            "Whole files are never auto-deleted; review and remove it manually, then re-run."
        );
      } else if (stateRecord === undefined) {
        status = { kind: "respect-foreign" };
      } else {
        refusals.push(
          `${write.path}: biner no longer projects this whole-file surface, but it changed ` +
            "since the last recorded emission. Biner will not delete foreign edits; reconcile it manually."
        );
      }
    } else if (write.existing === null) {
      status = { kind: "create" };
    } else if (
      !write.changed &&
      (write.kind === "json-fields" || markerMatches || stateMatches)
    ) {
      // Equality is not ownership proof for whole files. Shared fields are
      // safe by construction, while a whole file must still have provenance
      // or local history before Biner may record it as owned.
      status = { kind: "unchanged" };
    } else if (write.kind === "json-fields" && !write.requiresOwnershipProof) {
      // The merge is surgical: only biner-managed fields can differ, foreign
      // fields ride along untouched. Managed drift by construction.
      status = { kind: "update-managed", reason: "shared-fields" };
    } else if (markerMatches) {
      status = { kind: "update-managed", reason: "provenance-marker" };
    } else if (stateMatches) {
      status = { kind: "update-managed", reason: "state-history" };
    } else if (write.classifyForeign?.(write.existing) === "respect") {
      status = { kind: "respect-foreign" };
    } else {
      const diff = renderDiff(write.existing, write.content);
      status = { diff, kind: "refuse-foreign" };
      refusals.push(
        `${write.path}: an unmanaged file exists here and biner cannot prove it emitted it ` +
          `(no provenance marker, no local history). biner never replaces unmanaged content.\n` +
          `Move the file aside or adopt it explicitly, then re-run.\n${diff}`
      );
    }
    files.push({ path: write.path, status });
  }

  return {
    dirty: files.some(
      (f) => f.status.kind === "create" || f.status.kind === "update-managed"
    ),
    files,
    refusals,
  };
};

/** Build the post-apply state manifest (last-emitted hashes). */
export const manifestAfterApply = (
  emitterFormatVersion: number,
  inputHash: string,
  writes: readonly ResolvedWrite[]
): Omit<StateManifest, "generator"> => {
  const files: Record<string, FileRecord> = {};
  for (const write of writes) {
    files[write.path] = {
      kind: write.kind,
      lastEmittedHash: contentHash(write.content),
      ...(write.claudeLinks === undefined
        ? {}
        : { claudeLinks: write.claudeLinks }),
    };
  }
  return { emitterFormatVersion, files, inputHash };
};
