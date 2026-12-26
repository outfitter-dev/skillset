import type { BinerConfig, Target } from "./config/schema";
import type { ResolvedWrite } from "./emit/project";
import type { ManagedProjection } from "./emit/types";
import type { StateManifest } from "./ownership/state";

export type Env = Readonly<Record<string, string | undefined>>;

export interface LoadedRepo {
  readonly config: BinerConfig;
  readonly source: string;
  readonly projection: ManagedProjection;
  readonly writes: readonly ResolvedWrite[];
  readonly state: StateManifest | null;
  /** Why local history could not be looked up in a Git repository, if it could not. */
  readonly historyError?: string;
  readonly key: string | null;
}

export interface SourceInput {
  readonly value: unknown;
  readonly source: string;
  /**
   * The targets this consumer manages. When set, only these targets (and the
   * shared surfaces only they activate) are retired when the source does not
   * select them; files of other targets are left alone. When omitted, every
   * registered target the source does not select is retired.
   */
  readonly managedTargets?: readonly Target[];
}
