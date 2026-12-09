export type BootstrapCommand =
  | "agent"
  | "claude"
  | "codex"
  | "cursor"
  | "doctor"
  | "repo"
  | "t3code"
  | "teardown";
export type BunPolicy = "compatible" | "strict";

export interface BootstrapConfig {
  readonly agent: {
    readonly stackMaxLines: number;
  };
  readonly checks: {
    readonly optionalTools: readonly string[];
  };
  readonly cleanup: {
    readonly directories: readonly string[];
    readonly files: readonly string[];
  };
  readonly bun: {
    readonly versionFile: string;
  };
  readonly defaults: {
    readonly command: BootstrapCommand;
    readonly localBunPolicy: BunPolicy;
    readonly remoteBunPolicy: BunPolicy;
  };
  readonly root: {
    readonly envVars: readonly string[];
    readonly fallbackToGitRoot: boolean;
  };
}

export const loadBootstrapConfig = (): BootstrapConfig => ({
  agent: {
    stackMaxLines: 80,
  },
  checks: {
    optionalTools: ["git", "gh", "rg", "jq", "direnv"],
  },
  cleanup: {
    directories: ["dist"],
    files: [],
  },
  bun: {
    versionFile: ".bun-version",
  },
  defaults: {
    command: "repo",
    localBunPolicy: "compatible",
    remoteBunPolicy: "strict",
  },
  root: {
    envVars: [
      "T3CODE_WORKTREE_PATH",
      "T3CODE_PROJECT_ROOT",
      "CODEX_WORKTREE_PATH",
      "CLAUDE_PROJECT_DIR",
      "GITHUB_WORKSPACE",
    ],
    fallbackToGitRoot: true,
  },
});
