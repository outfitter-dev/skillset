/**
 * Classifies one target before anything is written. The record of what was
 * written last belongs to the caller (a lock, a manifest, local state) and is
 * passed in as a fingerprint, with the function that made it.
 */

export interface WriteRecord {
  /** The caller's fingerprint of the content it wrote last. */
  readonly fingerprint: string;
}

export interface Target {
  readonly path: string;
  /** What is on disk now, or null when nothing is there. */
  readonly existing: string | null;
  /** What should be there, or null when the target should be gone. */
  readonly desired: string | null;
  readonly record?: WriteRecord | undefined;
  /**
   * The caller found its own provenance marker in `existing`. A marker proves
   * ownership even without a matching record.
   */
  readonly marked?: boolean | undefined;
}

export type Fingerprint = (content: string) => string;

export type Classification =
  /** Nothing there and nothing wanted. */
  | { readonly kind: "absent" }
  /** Nothing there yet. */
  | { readonly kind: "create" }
  /** Already as wanted. `owned` says whether the record also proves it ours. */
  | { readonly kind: "unchanged"; readonly owned: boolean }
  /** Ours and out of date: matches the record or carries the marker. */
  | { readonly kind: "update" }
  /** Ours and no longer wanted: matches the record or carries the marker. */
  | { readonly kind: "remove" }
  /** We wrote it, then someone changed it. Never overwritten or removed. */
  | { readonly kind: "hand-edited" }
  /** Not ours: no record of writing it. Never overwritten or removed. */
  | { readonly kind: "foreign" };

export const classifyTarget = (
  { desired, existing, marked, record }: Target,
  fingerprint: Fingerprint
): Classification => {
  const owned =
    existing !== null &&
    (marked === true ||
      (record !== undefined && fingerprint(existing) === record.fingerprint));
  if (existing === null) {
    return { kind: desired === null ? "absent" : "create" };
  }
  if (existing === desired) return { kind: "unchanged", owned };
  if (owned) return { kind: desired === null ? "remove" : "update" };
  return { kind: record === undefined ? "foreign" : "hand-edited" };
};

/** Whether a classification lets the writer act on the target. */
export const isWritable = (classification: Classification): boolean =>
  classification.kind === "create" ||
  classification.kind === "update" ||
  classification.kind === "remove";
