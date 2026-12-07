/**
 * Turns targets into a plan: the writes the writer may make and the targets
 * it refuses. Nothing here touches a file.
 */
import {
  classifyTarget,
  isWritable,
  type Classification,
  type Fingerprint,
  type Target,
} from "./classify";

export interface PlannedWrite {
  readonly path: string;
  /** What the file must still hold when the write happens. */
  readonly expected: string | null;
  /** The new content, or null to remove the file. */
  readonly content: string | null;
}

export interface Refusal {
  readonly path: string;
  readonly kind: "foreign" | "hand-edited";
  /** A short line diff from what is there to what was wanted. */
  readonly diff: string;
}

export interface Plan {
  readonly targets: readonly {
    readonly path: string;
    readonly classification: Classification;
  }[];
  readonly writes: readonly PlannedWrite[];
  readonly refusals: readonly Refusal[];
}

export const planWrites = (
  targets: readonly Target[],
  fingerprint: Fingerprint
): Plan => {
  const seen = new Set<string>();
  const classified = targets.map((target) => {
    if (seen.has(target.path)) {
      throw new Error(`${target.path} is planned twice`);
    }
    seen.add(target.path);
    return { classification: classifyTarget(target, fingerprint), target };
  });
  return {
    refusals: classified.flatMap(({ classification, target }): Refusal[] =>
      classification.kind === "foreign" || classification.kind === "hand-edited"
        ? [
            {
              diff: lineDiff(target.existing ?? "", target.desired ?? ""),
              kind: classification.kind,
              path: target.path,
            },
          ]
        : []
    ),
    targets: classified.map(({ classification, target }) => ({
      classification,
      path: target.path,
    })),
    writes: classified
      .filter(({ classification }) => isWritable(classification))
      .map(({ target }) => ({
        content: target.desired,
        expected: target.existing,
        path: target.path,
      })),
  };
};

/** A bounded, deterministic diff for refusal messages. */
export const lineDiff = (actual: string, wanted: string, maxLines = 20): string => {
  const before = actual.split("\n");
  const after = wanted.split("\n");
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) {
    head += 1;
  }
  let tailBefore = before.length - 1;
  let tailAfter = after.length - 1;
  while (
    tailBefore >= head &&
    tailAfter >= head &&
    before[tailBefore] === after[tailAfter]
  ) {
    tailBefore -= 1;
    tailAfter -= 1;
  }
  const lines = [
    ...before.slice(head, tailBefore + 1).map((line) => `- ${line}`),
    ...after.slice(head, tailAfter + 1).map((line) => `+ ${line}`),
  ];
  return lines.length > maxLines
    ? [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more differing lines`].join("\n")
    : lines.join("\n");
};
