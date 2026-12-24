import type { PreprocessContext } from "./preprocess";
import type { BuildGraph } from "./types";

/** Preprocess context that reports references under the skill or rule that owns them. */
export function recordReferencesFor(
  graph: BuildGraph,
  owner: string | undefined
): Pick<PreprocessContext, "recordReference"> {
  const record = graph.recordReference;
  return record === undefined || owner === undefined
    ? {}
    : { recordReference: (reference) => record(owner, reference) };
}
