import { compareStrings } from "@skillset/core/internal/path";
import {
  pluginScopeFromSourceUnit,
  sourceUnitDisplay,
  sourceUnitDisplays,
} from "@skillset/core/internal/source-unit-selector";

import { quoteShellArgument } from "@skillset/core/internal/shell-argument";
import type {
  ChangeBump,
  ChangeCheckIssue,
  PendingChangeEntry,
} from "./change-entries";

/** The source units one scoped release covers. */
export interface ReleaseSelection {
  /** The selectors as given. */
  readonly requested: readonly string[];
  /** The units released: a plugin member stands for its whole plugin. */
  readonly units: readonly string[];
}

/** A pending entry a scoped release leaves pending. */
export interface ReleaseDeferredEntry {
  readonly bump?: ChangeBump;
  readonly id?: string;
  readonly ignored: boolean;
  readonly path: string;
  readonly ref?: string;
  readonly scopes: readonly string[];
}

/** A pending entry a scoped release can neither consume nor leave alone. */
export interface ReleaseSpanningEntry extends ReleaseDeferredEntry {
  /** What the entry has in common with the selection. */
  readonly inSelection: readonly string[];
  /** What the selection would have to add to consume the entry. */
  readonly outOfSelection: readonly string[];
  /**
   * `scopes`: the entry names units on both sides. `shared-version`: it names
   * only units outside, but this release would change a version or baseline
   * they depend on.
   */
  readonly reason: "scopes" | "shared-version";
  /** The ways to clear the conflict, as instructions. */
  readonly resolutions: readonly string[];
}

export interface ReleaseSelectionReport extends ReleaseSelection {
  readonly deferred: readonly ReleaseDeferredEntry[];
  readonly spanning: readonly ReleaseSpanningEntry[];
  /** Problems outside the selection, which do not block this release. */
  readonly warnings: readonly ChangeCheckIssue[];
}

/**
 * Expands requested selectors to the units that release together. A member's
 * entry always bumps its plugin, so releasing one member and leaving another
 * pending would bump the plugin twice; the plugin is the smallest unit.
 */
export const releaseSelection = (
  requested: readonly string[]
): ReleaseSelection => ({
  requested,
  units: [
    ...new Set(
      requested.map((selector) => pluginScopeFromSourceUnit(selector) ?? selector)
    ),
  ].toSorted(compareStrings),
});

export const selectionCovers = (
  selection: ReleaseSelection,
  scope: string
): boolean =>
  selection.units.includes(pluginScopeFromSourceUnit(scope) ?? scope);

export interface SplitPendingEntries {
  readonly consumed: readonly PendingChangeEntry[];
  readonly deferred: readonly PendingChangeEntry[];
  readonly spanning: readonly ReleaseSpanningEntry[];
}

export const splitPendingEntries = (
  entries: readonly PendingChangeEntry[],
  selection: ReleaseSelection
): SplitPendingEntries => {
  const consumed: PendingChangeEntry[] = [];
  const deferred: PendingChangeEntry[] = [];
  const spanning: ReleaseSpanningEntry[] = [];
  for (const entry of entries) {
    const inside = entry.scopes.filter((scope) =>
      selectionCovers(selection, scope)
    );
    if (inside.length === 0) {
      deferred.push(entry);
    } else if (inside.length === entry.scopes.length) {
      consumed.push(entry);
    } else {
      spanning.push(
        spanningEntry(
          entry,
          "scopes",
          inside,
          entry.scopes.filter((scope) => !inside.includes(scope))
        )
      );
    }
  }
  return { consumed, deferred, spanning };
};

export const deferredEntry = (
  entry: PendingChangeEntry
): ReleaseDeferredEntry => ({
  ...(entry.bump === undefined ? {} : { bump: entry.bump }),
  ...(entry.id === undefined
    ? {}
    : { id: entry.id, ref: `@${entry.id.slice(0, 6)}` }),
  ignored: entry.ignored,
  path: entry.path,
  scopes: entry.scopes,
});

export const spanningEntry = (
  entry: PendingChangeEntry,
  reason: ReleaseSpanningEntry["reason"],
  inSelection: readonly string[],
  outOfSelection: readonly string[]
): ReleaseSpanningEntry => {
  const add = [
    ...new Set(
      outOfSelection.map((scope) => pluginScopeFromSourceUnit(scope) ?? scope)
    ),
  ].toSorted(compareStrings);
  return {
    ...deferredEntry(entry),
    inSelection,
    outOfSelection,
    reason,
    resolutions: [
      `add ${add.join(" ")} to the selection`,
      reason === "scopes"
        ? `${entry.format === "frontmatter" ? "run `skillset change migrate --yes`, then " : ""}split it with \`skillset change split ${[entry.id === undefined ? entry.path : `@${entry.id}`, ...outOfSelection].map(quoteShellArgument).join(" ")}\``
        : "release everything together by giving no source units",
    ],
  };
};

/** One line per spanning entry, for the plan and for the refusal. */
export const describeSpanningEntry = (entry: ReleaseSpanningEntry): string => {
  const subject = `${entry.ref ?? entry.path} ${sourceUnitDisplays(entry.scopes)}`;
  const relation =
    entry.reason === "scopes"
      ? `in the selection: ${sourceUnitDisplays(entry.inSelection)}; outside it: ${sourceUnitDisplays(entry.outOfSelection)}`
      : `this release would also change what it builds on: ${entry.inSelection.map((scope) => sourceUnitDisplay(scope)).join(", ")}`;
  return `${subject}: ${relation}. To resolve, ${entry.resolutions.join(", or ")}.`;
};
