/**
 * The shape every provider adapter produces: a flat, sorted list of facts read
 * from one release of an app. Two snapshots diff by subject and key, so a
 * change in a provider shows up as added, removed and changed facts.
 */

export type JsonValue =
  | boolean
  | number
  | string
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface SourcedFact {
  /** A subject from the providers legend, such as `hooks` or `compat`. */
  readonly subject: string;
  /** Stable within the subject. It never holds a machine path or a time. */
  readonly key: string;
  readonly value: JsonValue;
  /** The id of the source in the providers legend the fact was read from. */
  readonly source: string;
}

export interface SourcedRelease {
  readonly version: string;
  /** The build commit the app reports, when it reports one. */
  readonly build?: string;
  /** The sha256 of the release artifact the facts were read from. */
  readonly artifactDigest?: string;
}

export interface SourcedSnapshot {
  readonly provider: string;
  readonly release: SourcedRelease;
  readonly facts: readonly SourcedFact[];
}

export interface SourcedFactChange {
  readonly subject: string;
  readonly key: string;
  readonly before: JsonValue;
  readonly after: JsonValue;
}

export interface SourcedSnapshotDiff {
  readonly added: readonly SourcedFact[];
  readonly removed: readonly SourcedFact[];
  readonly changed: readonly SourcedFactChange[];
}

const factId = ({ subject, key }: Pick<SourcedFact, "key" | "subject">) =>
  `${subject}\u0000${key}`;

const compareText = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

/** Sorts object keys so equal values always serialize to equal text. */
export const canonicalJson = (value: JsonValue): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value).toSorted(([left], [right]) =>
    compareText(left, right)
  );
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`;
};

/** Orders facts by subject then key, and rejects two facts with one identity. */
export const sortFacts = (facts: readonly SourcedFact[]): SourcedFact[] => {
  const seen = new Set<string>();
  for (const fact of facts) {
    const id = factId(fact);
    if (seen.has(id)) {
      throw new Error(`duplicate fact ${fact.subject}/${fact.key}`);
    }
    seen.add(id);
  }
  return facts.toSorted((left, right) =>
    compareText(factId(left), factId(right))
  );
};

export const diffSnapshots = (
  before: SourcedSnapshot,
  after: SourcedSnapshot
): SourcedSnapshotDiff => {
  const previous = new Map(before.facts.map((fact) => [factId(fact), fact]));
  const current = new Map(after.facts.map((fact) => [factId(fact), fact]));
  const added: SourcedFact[] = [];
  const changed: SourcedFactChange[] = [];
  for (const [id, fact] of current) {
    const old = previous.get(id);
    if (old === undefined) {
      added.push(fact);
    } else if (canonicalJson(old.value) !== canonicalJson(fact.value)) {
      changed.push({
        after: fact.value,
        before: old.value,
        key: fact.key,
        subject: fact.subject,
      });
    }
  }
  const removed = [...previous]
    .filter(([id]) => !current.has(id))
    .map(([, fact]) => fact);
  return { added, changed, removed };
};

export const isEmptyDiff = ({ added, changed, removed }: SourcedSnapshotDiff) =>
  added.length + changed.length + removed.length === 0;
