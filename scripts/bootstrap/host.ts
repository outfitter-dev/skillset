import { resolve } from "node:path";

import type { BootstrapConfig, BunPolicy } from "./config";
import { DEFAULT_REPO_ROOT, isRepoRoot, run } from "./shared";

export type HostProvider =
  | "claude"
  | "codex"
  | "cursor"
  | "devin"
  | "t3code"
  | "generic";

export interface HostInfo {
  readonly bunPolicy: BunPolicy;
  readonly provider: HostProvider;
  readonly remote: boolean;
}

const readBoolean = (value: string | undefined): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }
  return ["1", "true", "yes"].includes(value.toLowerCase());
};

const detectProvider = (env: NodeJS.ProcessEnv): HostProvider => {
  const explicitProvider = env["SKILLSET_AGENT_ENV_PROVIDER"] as
    | HostProvider
    | undefined;
  if (explicitProvider !== undefined) {
    return explicitProvider;
  }
  if (
    env["T3CODE_WORKTREE_PATH"] !== undefined ||
    env["T3CODE_PROJECT_ROOT"] !== undefined ||
    env["T3CODE_THREAD_ID"] !== undefined
  ) {
    return "t3code";
  }
  if (env["CODEX_WORKTREE_PATH"] !== undefined) {
    return "codex";
  }
  if (
    env["CLAUDE_PROJECT_DIR"] !== undefined ||
    env["CLAUDECODE"] !== undefined
  ) {
    return "claude";
  }
  if (env["CURSOR_AGENT"] !== undefined) {
    return "cursor";
  }
  if (env["GITHUB_WORKSPACE"] !== undefined) {
    return "devin";
  }
  return "generic";
};

const providerRootEnvVars = (
  provider: HostProvider | undefined
): readonly string[] => {
  switch (provider) {
    case "codex": {
      return ["CODEX_WORKTREE_PATH"];
    }
    case "claude": {
      return ["CLAUDE_PROJECT_DIR"];
    }
    case "devin": {
      return ["GITHUB_WORKSPACE"];
    }
    case "t3code": {
      return ["T3CODE_WORKTREE_PATH", "T3CODE_PROJECT_ROOT"];
    }
    // Cursor agents run from the checked-out working directory and expose no
    // root-pointing env var, so fall through to cwd / git-root resolution.
    case "cursor":
    case "generic":
    case undefined: {
      return [];
    }
    default: {
      const exhaustive: never = provider;
      return exhaustive;
    }
  }
};

export const detectHost = (
  env: NodeJS.ProcessEnv,
  config: BootstrapConfig
): HostInfo => {
  const explicitRemote = readBoolean(env["SKILLSET_AGENT_ENV_REMOTE"]);
  const remote =
    explicitRemote ??
    (env["CLAUDE_CODE_REMOTE"] === "true" ||
      env["GITHUB_ACTIONS"] === "true" ||
      env["CI"] === "true");
  const explicitPolicy = env["SKILLSET_AGENT_BUN_POLICY"] as
    | BunPolicy
    | undefined;

  return {
    bunPolicy:
      explicitPolicy ??
      (remote
        ? config.defaults.remoteBunPolicy
        : config.defaults.localBunPolicy),
    provider: detectProvider(env),
    remote,
  };
};

export const resolveRepoRoot = (
  cwd: string,
  env: NodeJS.ProcessEnv,
  config: BootstrapConfig,
  provider?: HostProvider
): string => {
  const providerEnvVars = providerRootEnvVars(provider);
  const orderedEnvVars = [
    ...providerEnvVars,
    ...config.root.envVars.filter((name) => !providerEnvVars.includes(name)),
  ];

  for (const name of orderedEnvVars) {
    const candidate = env[name];
    if (candidate !== undefined && isRepoRoot(candidate)) {
      return resolve(candidate);
    }
  }

  if (isRepoRoot(cwd)) {
    return resolve(cwd);
  }

  if (config.root.fallbackToGitRoot) {
    const result = run(["git", "rev-parse", "--show-toplevel"], cwd);
    const candidate = result.stdout.trim();
    if (result.exitCode === 0 && isRepoRoot(candidate)) {
      return resolve(candidate);
    }
  }

  return DEFAULT_REPO_ROOT;
};
