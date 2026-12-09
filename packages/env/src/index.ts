/**
 * `@skillset/env` compiles one environment source into the setup, teardown and
 * worktree-sharing files each agent host reads, and owns those files once
 * written. The surface below is what Climb uses today.
 *
 * @example
 * ```ts
 * import { check } from "@skillset/env";
 *
 * const result = check(process.cwd(), process.env);
 * ```
 */
export {
  apply,
  check,
  doctor,
  init,
  loadRepo,
  preflightWrite,
} from "./pipeline";
export type {
  ApplyResult,
  CheckResult,
  DoctorReport,
  Env,
  InitOptions,
  InitResult,
  LoadedRepo,
  SourceInput,
} from "./pipeline";
export { buildInit } from "./pipeline-init-build";
export type { Result } from "./config/result";
export { parseBinerValue, TARGETS } from "./config/schema";
export { writeFileAtomic } from "./emit/atomic";
export { EMITTER_FORMAT_VERSION } from "./emit/types";
export {
  gatherRepoIdentity,
  previousClimbStateKey,
  stateKey,
} from "./ownership/identity";
export { contentHash, loadState, saveState, stateDir } from "./ownership/state";
export type { FileRecord } from "./ownership/state";
export { ENGINE_VERSION } from "./version";
