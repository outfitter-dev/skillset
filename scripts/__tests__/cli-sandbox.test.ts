import { expect, test } from "bun:test";
import { homedir } from "node:os";
import path from "node:path";

import { isPathInside } from "@skillset/core/internal/path";

import { validateTestSandbox } from "../../apps/skillset/src/verification-sandbox";
import { createOwnedCliTestEnvironment } from "../test-helpers/cli-sandbox";

test("SET-650: CLI subprocess environments derive state and Git isolation from the validated sandbox", async () => {
  const sandbox = await validateTestSandbox();
  const owned = await createOwnedCliTestEnvironment({
    GIT_DIR: ".git",
    GIT_INDEX_FILE: ".git/index",
    GIT_WORK_TREE: process.cwd(),
  });
  const nested = await validateTestSandbox(owned.env);
  const canonicalTmp = path.dirname(sandbox.descriptor.sandboxPath);
  const ownedTemp = owned.env.TEMP;
  const ownedTmp = owned.env.TMP;
  const ownedTmpdir = owned.env.TMPDIR;
  if (
    ownedTemp === undefined ||
    ownedTmp === undefined ||
    ownedTmpdir === undefined
  ) {
    throw new Error("owned CLI temp roots are missing");
  }

  expect(
    isPathInside(sandbox.descriptor.sandboxPath, nested.descriptor.sandboxPath)
  ).toBe(true);
  expect(owned.env.HOME).toBe(process.env.HOME ?? homedir());
  expect(ownedTmpdir).toBe(process.env.TMPDIR ?? canonicalTmp);
  expect(path.resolve(ownedTmp)).toBe(
    path.resolve(process.env.TMP ?? ownedTmpdir)
  );
  expect(path.resolve(ownedTemp)).toBe(
    path.resolve(process.env.TEMP ?? ownedTmpdir)
  );
  for (const root of [
    owned.env.XDG_CACHE_HOME,
    owned.env.XDG_CONFIG_HOME,
    owned.env.XDG_DATA_HOME,
    owned.env.XDG_STATE_HOME,
    owned.env.CLAUDE_CONFIG_DIR,
    owned.env.CODEX_HOME,
    owned.env.CURSOR_CONFIG_DIR,
  ]) {
    expect(root).toBeDefined();
    if (root === undefined) {
      throw new Error("owned CLI state root is missing");
    }
    expect(isPathInside(nested.descriptor.sandboxPath, root)).toBe(true);
  }
  expect(owned.env.GIT_CONFIG_GLOBAL).toBe(nested.git.global);
  expect(owned.env.GIT_CONFIG_SYSTEM).toBe(nested.git.system);
  expect(owned.env.GIT_TERMINAL_PROMPT).toBe("0");
  expect(owned.env.GIT_DIR).toBeUndefined();
  expect(owned.env.GIT_INDEX_FILE).toBeUndefined();
  expect(owned.env.GIT_WORK_TREE).toBeUndefined();
});

test("SET-650: the CLI environment rejects the former fixed shared state root", async () => {
  const sandbox = await validateTestSandbox();
  await expect(
    createOwnedCliTestEnvironment({
      XDG_CONFIG_HOME: path.join(
        path.dirname(sandbox.descriptor.sandboxPath),
        "skillset-marketplace-cli-xdg"
      ),
    })
  ).rejects.toThrow(
    "XDG_CONFIG_HOME must stay inside the validated test sandbox"
  );
});
