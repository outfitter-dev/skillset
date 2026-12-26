// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import nodePath from "node:path";

import {
  gatherRepoIdentity,
  gitCommonDirPath,
  NotARepositoryError,
  stateKey,
} from "../src/ownership/identity";
import { scratchDir } from "./support/fixture";
import { sandbox } from "./support/pipeline";
import { createScratch } from "./support/scratch";
import { describeWithGit, SLOW } from "./support/slow";

describe("repo identity gathering", () => {
  test("keeps POSIX, drive-letter, and UNC common directories absolute", () => {
    expect(gitCommonDirPath("/repo", "/repo/.git")).toBe("/repo/.git");
    expect(gitCommonDirPath("/repo", "C:\\repo\\.git")).toBe("C:\\repo\\.git");
    expect(gitCommonDirPath("/repo", "\\\\server\\share\\.git")).toBe(
      "\\\\server\\share\\.git"
    );
    expect(gitCommonDirPath("/repo", ".git/worktrees/one")).toBe(
      "/repo/.git/worktrees/one"
    );
  });
  describeWithGit("isolated Git identity", () => {
    test(
      "reads remote and common dir from a real git repo",
      () => {
        using fixture = createScratch({ layers: [] });
        fixture.repo.git(
          "remote",
          "set-url",
          "origin",
          "git@github.com:example/thing.git"
        );
        const identity = gatherRepoIdentity(fixture.repo.dir, fixture.env);
        expect(identity.remote).toBe("github.com/example/thing");
        expect(identity.name).toBe("thing");
        expect(identity.gitCommonDir.endsWith(".git")).toBe(true);
        expect(identity.gitDir).toBe(identity.gitCommonDir);
      },
      SLOW
    );
    test(
      "a linked worktree has its own git dir and state key",
      () => {
        using fixture = createScratch({ layers: [] });
        const linked = nodePath.join(fixture.root, "linked");
        fixture.repo.git("worktree", "add", "-q", "--detach", linked);
        const main = gatherRepoIdentity(fixture.repo.dir, fixture.env);
        const other = gatherRepoIdentity(linked, fixture.env);
        expect(other.gitCommonDir).toBe(main.gitCommonDir);
        expect(other.gitDir).not.toBe(main.gitDir);
        expect(stateKey(other)).not.toBe(stateKey(main));
      },
      SLOW
    );
    test(
      "ignores inherited Git checkout redirection and fsmonitor injection",
      () => {
        using fixture = createScratch({ layers: [] });
        const other = fixture.gitClone("other");
        const sentinel = nodePath.join(fixture.root, "fsmonitor-ran");
        const before = gatherRepoIdentity(fixture.repo.dir, fixture.env);
        expect(
          gatherRepoIdentity(fixture.repo.dir, { XDG_STATE_HOME: fixture.root })
        ).toEqual(before);
        const actual = gatherRepoIdentity(fixture.repo.dir, {
          ...fixture.env,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "core.fsmonitor",
          GIT_CONFIG_VALUE_0: `touch ${sentinel}`,
          GIT_DIR: nodePath.join(other.dir, ".git"),
          GIT_WORK_TREE: other.dir,
        });
        expect(actual).toEqual(before);
        expect(existsSync(sentinel)).toBe(false);
      },
      SLOW
    );
    test(
      "sandbox creation ignores an inherited Git directory without changing the external repo",
      () => {
        using fixture = createScratch({ layers: [] });
        const config = nodePath.join(fixture.repo.dir, ".git/config");
        const before = readFileSync(config, "utf-8");
        const head = fixture.repo.git("rev-parse", "HEAD");
        // Climb ran this in a child process. Skillset's test sandbox refuses to
        // start with GIT_DIR set, so the redirect is inherited in-process instead.
        const inherited = {
          GIT_DIR: process.env["GIT_DIR"],
          GIT_WORK_TREE: process.env["GIT_WORK_TREE"],
        };
        process.env["GIT_DIR"] = nodePath.join(fixture.repo.dir, ".git");
        process.env["GIT_WORK_TREE"] = fixture.repo.dir;
        let created: string;
        try {
          const box = sandbox(true);
          created = box.repo;
          box.cleanup();
        } finally {
          for (const [name, value] of Object.entries(inherited)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
        expect(created).not.toBe(fixture.repo.dir);
        expect(readFileSync(config, "utf-8")).toBe(before);
        expect(fixture.repo.git("rev-parse", "HEAD")).toBe(head);
      },
      SLOW
    );
  });
  describeWithGit("a repository reached through a link", () => {
    test(
      "keeps the identity of the folder the link leads to",
      () => {
        using fixture = createScratch({ layers: [] });
        const nested = nodePath.join(fixture.repo.dir, "nested");
        const other = nodePath.join(fixture.root, "other");
        mkdirSync(nested);
        mkdirSync(nodePath.join(other, ".git"), { recursive: true });
        const direct = gatherRepoIdentity(nested, fixture.env).gitCommonDir;
        for (const link of [
          nodePath.join(fixture.root, "link"),
          nodePath.join(other, "link"),
        ]) {
          symlinkSync(nested, link);
          expect(gatherRepoIdentity(link, fixture.env).gitCommonDir).toBe(
            direct
          );
        }
      },
      SLOW
    );
  });
  test("throws outside a git repository", () => {
    const dir = scratchDir("biner-nogit-");
    try {
      expect(() => gatherRepoIdentity(dir)).toThrow(/not a git repository/u);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  test("does not treat a dangling .git symlink as a missing repository", () => {
    const dir = scratchDir("biner-dangling-git-");
    try {
      symlinkSync("missing-git-target", nodePath.join(dir, ".git"));
      let thrown: unknown;
      try {
        gatherRepoIdentity(dir);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(NotARepositoryError);
      expect((thrown as Error).message).toMatch(/git rev-parse/u);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  test("does not treat an unreadable .git lookup as a missing repository", () => {
    const dir = scratchDir("biner-unreadable-git-");
    try {
      mkdirSync(nodePath.join(dir, ".git"));
      chmodSync(dir, 0o000);
      let thrown: unknown;
      try {
        gatherRepoIdentity(dir);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeDefined();
      expect(thrown).not.toBeInstanceOf(NotARepositoryError);
    } finally {
      chmodSync(dir, 0o755);
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
