import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { gitSafeEnv } from "@skillset/core/internal/git-env";
import { resolveInside } from "@skillset/core/internal/path";

import {
  TEST_SANDBOX_ENV,
  TEST_SANDBOX_SCHEMA_VERSION,
  testSandboxGit,
  testSandboxXdg,
  validateTestSandbox,
} from "../../apps/skillset/src/verification-sandbox";
import type { TestSandboxDescriptor } from "../../apps/skillset/src/verification-sandbox";

export interface OwnedCliTestEnvironment {
  readonly env: Record<string, string>;
  readonly sandboxPath: string;
}

const STATE_ROOT_ENV = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "CURSOR_CONFIG_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
] as const;

const rejectExternalStateOverrides = (
  overrides: Readonly<Record<string, string | undefined>>,
  sandboxPath: string
): void => {
  for (const name of STATE_ROOT_ENV) {
    const candidate = overrides[name];
    if (candidate === undefined) {
      continue;
    }
    try {
      resolveInside(sandboxPath, candidate);
    } catch (error) {
      throw new Error(`${name} must stay inside the validated test sandbox`, {
        cause: error,
      });
    }
  }
};

const materializeCliSandbox = async (
  parent: TestSandboxDescriptor
): Promise<Awaited<ReturnType<typeof validateTestSandbox>>> => {
  const sandboxPath = await mkdtemp(
    path.join(parent.sandboxPath, "skillset-test-cli-")
  );
  const git = testSandboxGit(sandboxPath);
  const xdg = testSandboxXdg(sandboxPath);
  await Promise.all(
    Object.values(xdg).map((root) => mkdir(root, { recursive: true }))
  );
  await mkdir(path.join(sandboxPath, "git"));
  await Promise.all(
    Object.values(git).map((configPath) =>
      writeFile(configPath, "", { flag: "wx" })
    )
  );
  const descriptorPath = path.join(sandboxPath, "descriptor.json");
  await writeFile(
    descriptorPath,
    `${JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        invocationId: crypto.randomUUID(),
        repoRoot: parent.repoRoot,
        sandboxPath,
        schemaVersion: TEST_SANDBOX_SCHEMA_VERSION,
      },
      null,
      2
    )}\n`,
    { flag: "wx" }
  );
  return validateTestSandbox(
    {
      GIT_CONFIG_GLOBAL: git.global,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_SYSTEM: git.system,
      GIT_TERMINAL_PROMPT: "0",
      HOME: process.env.HOME,
      NODE_ENV: "test",
      [TEST_SANDBOX_ENV]: descriptorPath,
      XDG_CACHE_HOME: xdg.cache,
      XDG_CONFIG_HOME: xdg.config,
      XDG_DATA_HOME: xdg.data,
      XDG_STATE_HOME: xdg.state,
    },
    parent.repoRoot
  );
};

/**
 * Builds one CLI subprocess environment from the canonical validated test
 * sandbox. HOME and OS temp variables retain the runner's validated values;
 * mutable XDG and provider state gets a fresh owned root per subprocess.
 */
export const createOwnedCliTestEnvironment = async (
  overrides: Readonly<Record<string, string | undefined>> = {}
): Promise<OwnedCliTestEnvironment> => {
  const parent = await validateTestSandbox();
  rejectExternalStateOverrides(overrides, parent.descriptor.sandboxPath);
  const sandbox = await materializeCliSandbox(parent.descriptor);
  const canonicalTmp = tmpdir();
  const env = gitSafeEnv({
    ...process.env,
    ...overrides,
    GIT_CONFIG_GLOBAL: sandbox.git.global,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_SYSTEM: sandbox.git.system,
    GIT_TERMINAL_PROMPT: "0",
    HOME: process.env.HOME ?? homedir(),
    NODE_ENV: "test",
    TEMP: process.env.TEMP ?? canonicalTmp,
    TMP: process.env.TMP ?? canonicalTmp,
    TMPDIR: process.env.TMPDIR ?? canonicalTmp,
    [TEST_SANDBOX_ENV]: sandbox.descriptorPath,
  });
  env.CLAUDE_CONFIG_DIR = path.join(sandbox.xdg.config, "claude");
  env.CODEX_HOME = path.join(sandbox.xdg.config, "codex");
  env.CURSOR_CONFIG_DIR = path.join(sandbox.xdg.config, "cursor");
  env.XDG_CACHE_HOME = sandbox.xdg.cache;
  env.XDG_CONFIG_HOME = sandbox.xdg.config;
  env.XDG_DATA_HOME = sandbox.xdg.data;
  env.XDG_STATE_HOME = sandbox.xdg.state;
  await Promise.all(
    [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.CURSOR_CONFIG_DIR].map(
      (providerPath) => mkdir(providerPath, { recursive: true })
    )
  );
  await validateTestSandbox(env, parent.descriptor.repoRoot);

  return { env, sandboxPath: sandbox.descriptor.sandboxPath };
};
