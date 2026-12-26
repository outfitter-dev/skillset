import type { BinerConfig } from "./config/schema";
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
}
