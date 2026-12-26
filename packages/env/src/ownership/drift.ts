/**
 * Recompute-first drift classification.
 *
 * Expected output is recomputed from committed `biner.toml` (no lock file)
 * and diffed against the working tree. XDG state — when present — upgrades
 * classification from "conservative refusal" to "provably stale, safe to
 * rewrite". State influences ONLY classification and messages, never the
 * bytes that would be written.
 */

import { classifyTarget, lineDiff } from "@skillset/writer";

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
): string => lineDiff(actual, expected, maxLines);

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

/**
 * A plain generated whole file whose bytes differ from the last recorded
 * emission was edited by hand. Formats that keep foreign content in the file
 * (a merge step or in-band managed provenance) can differ legitimately, so
 * only files the generator writes entirely are held to their recorded hash.
 */
const editedSinceEmission = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): write is ResolvedWrite & { readonly existing: string } =>
  write.kind === "file" &&
  write.mergesForeignContent !== true &&
  write.hasManagedProvenance === undefined &&
  write.existing !== null &&
  record?.kind === "file" &&
  record.lastEmittedHash !== contentHash(write.existing);

const managedContentEditedSinceEmission = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): write is ResolvedWrite & { readonly existing: string } =>
  write.existing !== null &&
  write.managedContent?.existing !== null &&
  write.managedContent?.existing !== undefined &&
  record?.kind === "file" &&
  record.lastManagedHash !== undefined &&
  record.lastManagedHash !== contentHash(write.managedContent.existing) &&
  write.managedContent.existing !== write.managedContent.desired;

const managedContentHistoryIsAmbiguous = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): write is ResolvedWrite & { readonly existing: string } =>
  write.existing !== null &&
  write.managedContent?.existing !== null &&
  write.managedContent?.existing !== undefined &&
  write.managedContent.existing !== write.managedContent.desired &&
  record?.kind === "file" &&
  record.lastManagedHash === undefined &&
  record.lastEmittedHash !== contentHash(write.existing);

const retiredClaudeLinks = (
  write: ResolvedWrite,
  record: FileRecord | undefined
): boolean =>
  write.retirement === true &&
  record !== undefined &&
  record.claudeLinks !== null &&
  (currentLinks(write)?.length ?? 0) > 0;

/**
 * Classify resolved writes against optional local history. `historyError` says
 * that history may exist but could not be read; a marked file is then not
 * updated, because a hand edit cannot be ruled out.
 */
// oxlint-disable-next-line complexity -- retain the proven ownership decision order from Biner
export const classifyWrites = (
  writes: readonly ResolvedWrite[],
  state: StateManifest | null,
  historyError?: string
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
    const recognizedForeign =
      write.existing !== null &&
      write.classifyForeign?.(write.existing) === "respect";

    const targetRecord =
      stateRecord?.kind === write.kind
        ? { fingerprint: stateRecord.lastEmittedHash }
        : undefined;
    const isWholeFileHandEdit =
      markerMatches && editedSinceEmission(write, stateRecord);
    const isManagedContentHandEdit = managedContentEditedSinceEmission(
      write,
      stateRecord
    );
    const isManagedContentHistoryAmbiguous = managedContentHistoryIsAmbiguous(
      write,
      stateRecord
    );
    const classification = classifyTarget(
      {
        desired:
          write.retirement && write.kind === "file" ? null : write.content,
        existing: write.existing,
        marked:
          write.retirement && write.kind === "file"
            ? markerMatches
            : markerMatches && (!write.changed || !isWholeFileHandEdit),
        path: write.path,
        record: targetRecord,
      },
      contentHash
    );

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
      if (classification.kind === "remove") {
        refusals.push(
          `${write.path}: biner no longer projects this whole-file surface. ` +
            "Whole files are never auto-deleted; review and remove it manually, then re-run."
        );
      } else if (classification.kind === "foreign") {
        status = { kind: "respect-foreign" };
      } else {
        refusals.push(
          `${write.path}: biner no longer projects this whole-file surface, but it changed ` +
            "since the last recorded emission. Biner will not delete foreign edits; reconcile it manually."
        );
      }
    } else if (recognizedForeign && !markerMatches && !stateMatches) {
      // An external owner can replace a formerly generated path. Old history
      // proves only the bytes biner emitted, not ownership of different,
      // unmarked content now recognized as app-owned.
      status = { kind: "respect-foreign" };
    } else if (isManagedContentHandEdit || isManagedContentHistoryAmbiguous) {
      const diff = renderDiff(write.existing, write.content);
      status = { diff, kind: "refuse-foreign" };
      refusals.push(
        `${write.path}: the managed part of this generated file differs from the last recorded local apply. ` +
          "It may have been edited by hand or regenerated in another checkout. " +
          "biner will not overwrite the mismatch. Move the managed edit into the environment source " +
          "or restore the generated value before retrying. If this history predates managed content " +
          `tracking, apply the matching environment source once to refresh it.\n${diff}`
      );
    } else if (classification.kind === "create") {
      status = { kind: "create" };
    } else if (
      !write.changed &&
      (write.kind === "json-fields" ||
        (classification.kind === "unchanged" && classification.owned))
    ) {
      // Equality is not ownership proof for whole files. Shared fields are
      // safe by construction, while a whole file must still have provenance
      // or local history before Biner may record it as owned.
      status = { kind: "unchanged" };
    } else if (write.kind === "json-fields" && !write.requiresOwnershipProof) {
      // The merge is surgical: only biner-managed fields can differ, foreign
      // fields ride along untouched. Managed drift by construction.
      status = { kind: "update-managed", reason: "shared-fields" };
    } else if (isWholeFileHandEdit && classification.kind === "hand-edited") {
      const diff = renderDiff(write.existing, write.content);
      status = { diff, kind: "refuse-foreign" };
      refusals.push(
        `${write.path}: this generated file differs from the last recorded local apply. ` +
          "It may have been edited by hand or regenerated in another checkout. " +
          "biner will not overwrite the mismatch. After pulling regenerated output, " +
          "apply its matching environment declaration before changing it. This refreshes " +
          "history without rewriting output. Move any authored edit into the environment " +
          `source or restore the file before retrying.\n${diff}`
      );
    } else if (
      classification.kind === "update" &&
      markerMatches &&
      write.existing !== null &&
      historyError !== undefined
    ) {
      const diff = renderDiff(write.existing, write.content);
      status = { diff, kind: "refuse-foreign" };
      refusals.push(
        `${write.path}: local history could not be read because ${historyError}, so hand edits to this generated file ` +
          "cannot be ruled out. biner will not overwrite it. Fix the Git error and re-run, or remove " +
          `the file to have it generated again.\n${diff}`
      );
    } else if (classification.kind === "update" && markerMatches) {
      status = { kind: "update-managed", reason: "provenance-marker" };
    } else if (stateMatches) {
      status = { kind: "update-managed", reason: "state-history" };
    } else if (write.existing !== null && recognizedForeign) {
      status = { kind: "respect-foreign" };
    } else {
      const diff = renderDiff(write.existing ?? "", write.content);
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

const sameLinks = (
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined
): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The Claude link list this apply may record as its own. Equality is not
 * ownership: a list that already held the proposed value is claimed only when
 * history already proved ownership of that exact value. A list this apply
 * created or replaced is owned, because replacing a foreign list needs proof.
 */
const recordedClaudeLinks = (
  write: ResolvedWrite,
  previous: FileRecord | undefined
): readonly string[] | null | undefined => {
  if (write.claudeLinks === undefined || write.claudeLinks === null) {
    return write.claudeLinks;
  }
  const before = write.existing === null ? null : currentLinks(write);
  if (!sameLinks(before, write.claudeLinks)) {
    return write.claudeLinks;
  }
  const prior = previous?.claudeLinks;
  return Array.isArray(prior) && sameLinks(prior, before)
    ? write.claudeLinks
    : null;
};

/** Build the post-apply state manifest (last-emitted hashes). */
export const manifestAfterApply = (
  emitterFormatVersion: number,
  inputHash: string,
  writes: readonly ResolvedWrite[],
  previous: StateManifest | null = null,
  preservedPaths: readonly string[] = []
): Omit<StateManifest, "generator"> => {
  const files: Record<string, FileRecord> = {};
  for (const write of writes) {
    const claudeLinks = recordedClaudeLinks(write, previous?.files[write.path]);
    files[write.path] = {
      kind: write.kind,
      lastEmittedHash: contentHash(write.content),
      ...(write.managedContent === undefined
        ? {}
        : { lastManagedHash: contentHash(write.managedContent.desired) }),
      ...(claudeLinks === undefined ? {} : { claudeLinks }),
    };
  }
  // Targets this apply does not manage keep their last-emitted records.
  for (const path of preservedPaths) {
    const record = previous?.files[path];
    if (record !== undefined && files[path] === undefined) {
      files[path] = record;
    }
  }
  return { emitterFormatVersion, files, inputHash };
};
