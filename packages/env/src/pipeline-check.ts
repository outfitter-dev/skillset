import { ok } from "./config/result";
import type { Result } from "./config/result";
import type { ResolvedWrite } from "./emit/project";
import { classifyWrites } from "./ownership/drift";
import type { DriftReport } from "./ownership/drift";
import { loadRepo } from "./pipeline-load";
import type { Env, SourceInput } from "./pipeline-types";

export interface CheckResult {
  readonly report: DriftReport;
  readonly writes: readonly ResolvedWrite[];
}

/** `apply --check`: non-mutating drift check. Exit semantics: clean iff !dirty && no refusals. */
export const check = (
  repoRoot: string,
  env: Env,
  input?: SourceInput
): Result<CheckResult> => {
  const loaded = loadRepo(repoRoot, env, input);
  if (!loaded.ok) {
    return loaded;
  }
  return ok({
    report: classifyWrites(
      loaded.value.writes,
      loaded.value.state,
      loaded.value.historyError
    ),
    writes: loaded.value.writes,
  });
};
