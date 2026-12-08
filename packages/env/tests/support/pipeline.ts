import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import nodePath from "node:path";

import { envFor, writeIsolation } from "./scratch";
import { createScratch } from "./scratch";
import { scratchDir } from "./fixture";

export const APP_ENV = readFileSync(
  nodePath.join(
    import.meta.dir,
    "../fixtures",
    "codex",
    "app-skillset.toml"
  ),
  "utf-8"
);
export const SELF_TOML = `version = 1
targets = ["claude", "codex"]

[setup]
run = ["bun install"]

[share]
copy = ["/.env"]
link = ["node_modules"]

[codex]
name = "sandbox"
`;
export interface Sandbox {
  readonly repo: string;
  readonly env: Record<string, string>;
  readonly cleanup: () => void;
}
export const sandbox = (withGit = false): Sandbox => {
  if (withGit) {
    const fixture = createScratch({ layers: [] });
    const xdg = nodePath.join(fixture.root, "state");
    mkdirSync(nodePath.join(fixture.repo.dir, "node_modules"), {
      recursive: true,
    });
    return {
      cleanup: () => fixture[Symbol.dispose](),
      env: { ...fixture.env, XDG_STATE_HOME: xdg },
      repo: fixture.repo.dir,
    };
  }
  const root = scratchDir("climb-env-pipe-");
  writeIsolation(root);
  const repo = nodePath.join(root, "plain");
  mkdirSync(nodePath.join(repo, "node_modules"), { recursive: true });
  return {
    cleanup: () => rmSync(root, { force: true, recursive: true }),
    env: { ...envFor(root), XDG_STATE_HOME: nodePath.join(root, "state") },
    repo,
  };
};
