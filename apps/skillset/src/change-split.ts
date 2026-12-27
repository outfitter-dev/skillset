import { compareStrings } from "@skillset/core/internal/path";
import {
  pluginScopeFromSourceUnit,
  sourceUnitDisplay,
  sourceUnitDisplays,
} from "@skillset/core/internal/source-unit-selector";

import type { ChangeBump, PendingChangeEntry } from "./change-entries";
import type { ChangeLedgerLockOptions } from "./change-ledger-mutation";
import type { ChangeStatusOptions } from "./change-status";

export interface ChangeSplitOptions extends ChangeStatusOptions {
  readonly lock?: ChangeLedgerLockOptions;
  readonly ref: string;
  /** The source units to move into the new entry. */
  readonly move: readonly string[];
  readonly write: boolean;
}

export interface ChangeSplitSide {
  /** Missing on the new entry of a preview, whose id does not exist yet. */
  readonly path?: string;
  readonly ref?: string;
  readonly scopes: readonly string[];
}

export interface ChangeSplitReport {
  readonly bump?: ChangeBump;
  readonly group?: string;
  readonly ignored: boolean;
  readonly ledgerPath: string;
  readonly moved: ChangeSplitSide;
  /** What a split does not separate, as sentences. */
  readonly notes: readonly string[];
  readonly original: ChangeSplitSide;
  readonly written: boolean;
}

export interface PlannedChangeSplit {
  readonly id: string;
  readonly kept: readonly string[];
  readonly moved: readonly string[];
  readonly notes: readonly string[];
  /** Evidence of the moved scopes, exactly as the original entry records it. */
  readonly sourceHashes: ReadonlyMap<string, readonly string[]>;
}

export const planChangeSplit = (
  entry: PendingChangeEntry,
  requested: readonly string[]
): PlannedChangeSplit => {
  if (entry.format === "frontmatter") {
    throw new Error(
      "skillset: frontmatter pending entries must be migrated before they can be split"
    );
  }
  if (entry.id === undefined) {
    throw new Error(`skillset: pending change ${entry.path} is missing an id`);
  }
  const moved = [...new Set(requested)].toSorted(compareStrings);
  const foreign = moved.filter((scope) => !entry.scopes.includes(scope));
  if (foreign.length > 0) {
    throw new Error(
      `skillset: @${entry.id} does not name ${sourceUnitDisplays(foreign)}; it names ${sourceUnitDisplays(entry.scopes)}`
    );
  }
  const kept = entry.scopes.filter((scope) => !moved.includes(scope));
  if (kept.length === 0) {
    throw new Error(
      `skillset: a split must leave @${entry.id} at least one source unit; it names ${sourceUnitDisplays(entry.scopes)}`
    );
  }
  const unrecorded = moved.filter(
    (scope) => (entry.sourceHashes.get(scope) ?? []).length === 0
  );
  if (unrecorded.length > 0) {
    throw new Error(
      `skillset: @${entry.id} has no recorded source evidence for ${sourceUnitDisplays(unrecorded)}, so there is none to move; record it with \`skillset change refresh @${entry.id} --yes\`, then split`
    );
  }
  return {
    id: entry.id,
    kept,
    moved,
    notes: sharedPluginNotes(kept, moved),
    sourceHashes: new Map(
      moved.map((scope) => [scope, entry.sourceHashes.get(scope) ?? []])
    ),
  };
};

const pluginsOf = (scopes: readonly string[]): ReadonlySet<string> =>
  new Set(scopes.map((scope) => pluginScopeFromSourceUnit(scope) ?? scope));

/** A plugin and its members release together, so a split between them still shares one version. */
const sharedPluginNotes = (
  kept: readonly string[],
  moved: readonly string[]
): readonly string[] => {
  const keptPlugins = pluginsOf(kept);
  const scopes = [...kept, ...moved];
  return [...pluginsOf(moved)]
    .filter((scope) => keptPlugins.has(scope))
    .map((plugin) => {
      const members = scopes.filter(
        (scope) => pluginScopeFromSourceUnit(scope) === plugin
      );
      return `${sourceUnitDisplay(plugin)} is on both sides: releasing ${members.map((scope) => sourceUnitDisplay(scope)).join(" or ")} still bumps the plugin, and a release of the plugin takes both entries`;
    });
};
