import type { SkillsetOutputStateEvidence } from "@skillset/core";

export type DiffOutputPlanAuthority =
  | "new output"
  | "output changed"
  | "source ahead"
  | "unmanaged collision";

/** Classify one diff path from Core's output-state authority evidence. */
export const diffOutputPlanAuthority = (
  path: string,
  isNewOutput: boolean,
  outputState: SkillsetOutputStateEvidence
): DiffOutputPlanAuthority => {
  if (
    outputState.blockers.some(
      (blocker) =>
        blocker.code === "unmanaged-output-collision" && blocker.path === path
    )
  ) {
    return "unmanaged collision";
  }
  if (outputState.outputChanges.includes(path)) {
    return "output changed";
  }
  if (outputState.sourceChanges.includes(path) && isNewOutput) {
    return "new output";
  }
  return "source ahead";
};
