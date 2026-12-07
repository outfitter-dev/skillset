import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";
import { scratchDir } from "./fixture";

/** A checkout inside a scratch repository. */
export interface Checkout {
  readonly dir: string;
  /** Runs Git in this checkout and returns trimmed stdout; throws on failure. */
  readonly git: (...args: string[]) => string;
}

/** A throwaway Git repository with a local bare remote. Disposing it deletes everything. */
export interface Scratch extends Disposable {
  /** The environment every scratch command runs in, for code under test to run in too. */
  readonly env: Record<string, string>;
  /** A plain Git clone of the remote, standing in for another machine. */
  readonly gitClone: (name: string) => Checkout;
  readonly remote: string;
  readonly repo: Checkout;
  readonly root: string;
}

/**
 * The isolated environment for a scratch root: Skillset's test Git environment
 * with global config, templates and `HOME` pointed inside the root.
 */
export const envFor = (root: string): Record<string, string> => ({
  ...testGitEnv(),
  GIT_ATTR_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: nodePath.join(root, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TEMPLATE_DIR: nodePath.join(root, "git-template"),
  HOME: nodePath.join(root, "home"),
  NO_COLOR: "1",
  TZ: "UTC",
});

/** Writes the config files and directories the environment points at. */
export const writeIsolation = (root: string): void => {
  mkdirSync(nodePath.join(root, "home"));
  mkdirSync(nodePath.join(root, "git-template"));
  writeFileSync(nodePath.join(root, "gitconfig"), "[init]\n\tdefaultBranch = main\n");
};

const checkoutAt = (dir: string, env: Record<string, string>): Checkout => ({
  dir,
  git: (...args) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...testGitEnv(), ...env }, stderr: "pipe" });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
    }
    return result.stdout.toString().trim();
  },
});

/** Makes a scratch repository whose `main` holds `base.txt` and is pushed to a local bare remote. */
export const createScratch = (_options: { layers: readonly string[] } = { layers: [] }): Scratch => {
  const root = scratchDir("scratch-");
  writeIsolation(root);
  const env = envFor(root);
  const remote = nodePath.join(root, "remote.git");
  const top = checkoutAt(root, env);
  top.git("init", "--bare", "--initial-branch=main", remote);
  const dir = nodePath.join(root, "repo");
  top.git("clone", "--quiet", remote, dir);
  const repo = checkoutAt(dir, env);
  writeFileSync(nodePath.join(dir, "base.txt"), "base\n");
  repo.git("add", "base.txt");
  repo.git("commit", "--quiet", "-m", "base");
  repo.git("push", "--quiet", "origin", "main");
  return {
    env,
    gitClone: (name) => {
      const clone = nodePath.join(root, name);
      top.git("clone", "--quiet", remote, clone);
      return checkoutAt(clone, env);
    },
    remote,
    repo,
    root,
    [Symbol.dispose]: () => rmSync(root, { force: true, recursive: true }),
  };
};
