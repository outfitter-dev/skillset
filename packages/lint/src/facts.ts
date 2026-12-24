import type { LintFactSet, LintObservation } from "@skillset/schema";

type References = LintFactSet["references"];

const readers = (
  { edges, unavailable }: References,
  path: string,
  depth: number
): LintObservation<readonly string[]> => {
  if (unavailable !== undefined) {
    return { reason: unavailable, state: "unavailable" };
  }
  const owners = edges
    .filter((edge) => "path" in edge.to && edge.to.path === path && edge.chain.length <= depth)
    .map((edge) => edge.owner);
  return { state: "observed", value: [...new Set(owners)].toSorted() };
};

/** Units whose own files name `path`, each listed once however often it does. */
export const directReaders = (references: References, path: string) =>
  readers(references, path, 1);

/** Units that reach `path` directly or through other shared files. */
export const transitiveReaders = (references: References, path: string) =>
  readers(references, path, Number.POSITIVE_INFINITY);
