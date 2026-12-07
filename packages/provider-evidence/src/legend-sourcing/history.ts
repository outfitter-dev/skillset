/**
 * The record of how a provider's facts changed, one entry per release read.
 * Each entry names the release it was read from, so a change is always tied to
 * the version that introduced it. Entries are kept oldest release first.
 *
 * A release read after a later one (a backfill) changes the diff of the entry
 * that follows it. `rebuildHistory` therefore recomputes every entry from the
 * snapshots, and never edits one in place.
 */
import {
  diffSnapshots,
  type SourcedFact,
  type SourcedFactChange,
  type SourcedRelease,
  type SourcedSnapshot,
} from "./snapshot";

export interface HistoryEntry {
  readonly release: SourcedRelease;
  /** The day the release was published, when the feed says. `YYYY-MM-DD`. */
  readonly released?: string;
  /** The release this entry is compared with. Absent on the first entry. */
  readonly previous?: string;
  /**
   * True when releases between `previous` and this one were never read, so a
   * change listed here arrived somewhere in that range and not surely in this
   * release.
   */
  readonly gap: boolean;
  readonly added: readonly SourcedFact[];
  readonly removed: readonly SourcedFact[];
  readonly changed: readonly SourcedFactChange[];
}

export interface ProviderHistory {
  readonly provider: string;
  readonly entries: readonly HistoryEntry[];
}

export interface DatedSnapshot {
  readonly snapshot: SourcedSnapshot;
  readonly released?: string;
}

const segments = (version: string): (number | string)[] =>
  version
    .split(/[.+_-]/)
    .map((part) => (/^[0-9]+$/.test(part) ? Number(part) : part));

/** Orders dotted versions numerically: `1.0.9` before `1.0.10`. */
export const compareVersions = (left: string, right: string): number => {
  const [a, b] = [segments(left), segments(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const [x, y] = [a[index], b[index]];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
};

/**
 * `known` is every release the feed lists, read or not. It is how a gap is
 * detected; without it every entry after the first is marked as a gap unless
 * the caller says the releases are adjacent.
 */
export const rebuildHistory = (
  provider: string,
  snapshots: readonly DatedSnapshot[],
  known: readonly string[] = []
): ProviderHistory => {
  const ordered = snapshots.toSorted((left, right) =>
    compareVersions(left.snapshot.release.version, right.snapshot.release.version)
  );
  const empty: SourcedSnapshot = { facts: [], provider, release: { version: "" } };
  const entries = ordered.map(({ released, snapshot }, index): HistoryEntry => {
    if (snapshot.provider !== provider) {
      throw new Error(`snapshot for ${snapshot.provider} in ${provider} history`);
    }
    const before = ordered[index - 1]?.snapshot;
    const { version } = snapshot.release;
    if (before?.release.version === version) {
      throw new Error(`two snapshots for ${provider} ${version}`);
    }
    const skipped =
      before !== undefined &&
      known.some(
        (other) =>
          compareVersions(other, before.release.version) > 0 &&
          compareVersions(other, version) < 0
      );
    return {
      ...diffSnapshots(before ?? empty, snapshot),
      gap: before !== undefined && (known.length === 0 || skipped),
      release: snapshot.release,
      ...(before === undefined ? {} : { previous: before.release.version }),
      ...(released === undefined ? {} : { released }),
    };
  });
  return { entries, provider };
};

/** The release that first recorded a fact still present in the latest one. */
export const firstSeen = (
  history: ProviderHistory,
  subject: string,
  key: string
): SourcedRelease | undefined => {
  let seen: SourcedRelease | undefined;
  const matches = (fact: { key: string; subject: string }) =>
    fact.subject === subject && fact.key === key;
  for (const entry of history.entries) {
    if (entry.added.some(matches)) seen = entry.release;
    if (entry.removed.some(matches)) seen = undefined;
  }
  return seen;
};
